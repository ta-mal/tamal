import { expect, type Page, test } from './base';
import { DEMO, enter, lockTablet, pairByLink, typePin } from './helpers';

test.describe('pairing a tablet (contract 5.8)', () => {
  test('from the QR link: confirm the place, pair, see who may open it', async ({ page }) => {
    await page.goto(`/p#${DEMO.pairs}`);
    await expect(page.getByText('Taquería El Güero, Centro')).toBeVisible();
    // The token leaves the address bar and the history at once.
    expect(page.url()).not.toContain('tamal_pair_');
    await page.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    for (const name of ['Marisol', 'Beto', 'Ana', 'Chuy']) {
      await expect(page.getByRole('button', { name: new RegExp(`^${name} `) })).toBeVisible();
    }
  });

  test('an expired or used QR says so and offers another scan', async ({ page }) => {
    for (const [code, title] of [
      [DEMO.expired, 'Este QR ya venció'],
      [DEMO.used, 'Este QR ya se usó'],
    ] as const) {
      await page.goto(`/p#${code}`);
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Escanear otro QR' })).toBeVisible();
    }
  });

  test('waits as the server asks on 429 and 503, then pairs', async ({ page }) => {
    let refusals = 0;
    await page.route('**/v1/devices/pair', async (route) => {
      refusals += 1;
      if (refusals <= 2) {
        await route.fulfill({
          status: refusals === 1 ? 429 : 503,
          headers: { 'Retry-After': '2', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            error: {
              code: refusals === 1 ? 'rate_limited' : 'unavailable',
              message: 'busy',
              message_es:
                'Demasiadas solicitudes desde esta red. Se intentará de nuevo en un momento.',
            },
          }),
        });
      } else {
        await route.continue();
      }
    });
    await page.goto(`/p#${DEMO.pairs}`);
    await page.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(
      page.getByText(/Espera un momento\. Reintentamos en \d segundos?\./),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible({
      timeout: 15_000,
    });
    expect(refusals).toBe(3);
  });

  test('a long wait asked by the server can be left, and a very long one is not waited', async ({
    page,
  }) => {
    let seconds = 30;
    await page.route('**/v1/devices/pairing-codes/lookup', (route) =>
      route.fulfill({
        status: 429,
        headers: { 'Retry-After': String(seconds), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error: {
            code: 'rate_limited',
            message: 'wait',
            message_es: 'Demasiados intentos. Espera unos minutos.',
          },
        }),
      }),
    );
    await page.goto(`/p#${DEMO.pairs}`);
    await expect(
      page.getByText(/^Espera un momento\. Reintentamos en \d+ segundos\.$/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('button', { name: 'Escanear el QR' })).toBeVisible();

    seconds = 600;
    await page.goto(`/p#${DEMO.pairs}`);
    await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Intentar de nuevo' })).toBeVisible();
  });

  test('an answer lost on the way: the same QR again, after a reload, pairs', async ({
    page,
    request,
  }) => {
    const made = await request.post('/v1/devices/pairing-codes', {
      headers: { Authorization: 'Bearer mock-manager' },
      data: { location_id: '705e8e51-376b-5785-adbb-405eff4e2a22', device_name: 'Caja perdida' },
    });
    expect(made.status()).toBe(201);
    const code = new URL(((await made.json()) as { qr_text: string }).qr_text).hash.slice(1);

    // The server pairs, but its answer never reaches the tablet.
    let dropped = false;
    await page.route('**/v1/devices/pair', async (route) => {
      if (dropped) return route.continue();
      dropped = true;
      const reached = await request.post('/v1/devices/pair', {
        data: route.request().postDataJSON() as object,
      });
      expect(reached.status()).toBe(201);
      return route.abort('connectionreset');
    });
    await page.goto(`/p#${code}`);
    await page.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Intentar de nuevo' })).toBeVisible();

    await page.goto(`/p#${code}`);
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    await expect(page.getByText('Caja perdida')).toBeVisible();
  });

  /**
   * The tablet's pairing request is sent and its answer is lost, so it keeps its attempt; from
   * then on the server says the code is used (as it does once it paired this tablet). Nothing is
   * paired for real here: tests that pair tablets in the manager's list run beside this one.
   */
  async function lostAnswer(
    page: Page,
  ): Promise<{ code: string; sent: { device_id: string; retry_secret: string }[] }> {
    const code = DEMO.pairs;
    const sent: { device_id: string; retry_secret: string }[] = [];
    await page.route('**/v1/devices/pairing-codes/lookup', (route) => {
      // Before the first pairing request the code is good (a dev build may look twice).
      if (sent.length === 0) return route.fallback();
      return route.fulfill({
        status: 409,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error: {
            code: 'pairing_code_used',
            message: 'used',
            message_es: 'Ese código ya se usó.',
          },
        }),
      });
    });
    await page.route('**/v1/devices/pair', (route) => {
      sent.push(route.request().postDataJSON() as { device_id: string; retry_secret: string });
      return route.abort('connectionreset');
    });
    await page.goto(`/p#${code}`);
    await page.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Intentar de nuevo' })).toBeVisible();
    return { code, sent };
  }

  test('a kept attempt the server refuses says the QR was used, with no retry', async ({
    page,
  }) => {
    const { code } = await lostAnswer(page);
    // Another tablet used the code meanwhile: the repeat is refused.
    await page.unroute('**/v1/devices/pair');
    await page.route('**/v1/devices/pair', (route) =>
      route.fulfill({
        status: 409,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error: {
            code: 'pairing_code_used',
            message: 'used',
            message_es: 'Ese código ya se usó. Pide otro.',
          },
        }),
      }),
    );
    await page.goto(`/p#${code}`);
    await expect(page.getByRole('heading', { name: 'Este QR ya se usó' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Escanear otro QR' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Intentar de nuevo' })).toHaveCount(0);
  });

  test('a resend with no network offers to try again, with the same request', async ({ page }) => {
    const { code, sent } = await lostAnswer(page);
    let offline = true;
    await page.unroute('**/v1/devices/pair');
    await page.route('**/v1/devices/pair', (route) => {
      sent.push(route.request().postDataJSON() as { device_id: string; retry_secret: string });
      return offline ? route.abort('internetdisconnected') : route.continue();
    });
    await page.goto(`/p#${code}`);
    await expect(page.getByRole('heading', { name: 'Sin internet' })).toBeVisible();
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByRole('heading', { name: 'Sin internet' })).toBeVisible();
    offline = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    expect(new Set(sent.map((s) => s.device_id)).size).toBe(1);
    expect(new Set(sent.map((s) => s.retry_secret)).size).toBe(1);
    expect(sent.length).toBe(4);
  });

  test('a storage failure while reading the kept attempt shows an error, not a spinner', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the store as `this`
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key: IDBValidKey | IDBKeyRange) {
        if (key === 'sealed:pairing-attempt') throw new DOMException('disk', 'UnknownError');
        return get.call(this, key);
      };
    });
    await page.goto(`/p#${DEMO.used}`);
    await expect(
      page.getByRole('heading', { name: 'No se pudo usar el almacenamiento' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Escanear otro QR' })).toBeVisible();
  });

  test('a storage failure while saving the attempt shows an error, not a spinner', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the store as `this`
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
        if (key === 'sealed:pairing-attempt') throw new DOMException('disk', 'UnknownError');
        return put.call(this, value, key);
      };
    });
    await page.goto(`/p#${DEMO.pairs}`);
    await page.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'No se pudo usar el almacenamiento' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Escanear otro QR' })).toBeVisible();
  });

  test('a device id taken elsewhere gets a new one, with the same code', async ({ page }) => {
    const sent: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/v1/devices/pair'))
        sent.push((r.postDataJSON() as { device_id: string }).device_id);
    });
    await page.goto(`/p#${DEMO.taken}`);
    await page.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No se pudo vincular' })).toBeVisible();
    expect(new Set(sent).size).toBe(sent.length);
    expect(sent.length).toBeGreaterThan(1);
  });

  test('a damaged pairing link says the QR does not work', async ({ page }) => {
    await page.goto('/p#tamal_pair_cut-short');
    await expect(page.getByRole('heading', { name: 'Este QR no sirve' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Escanear otro QR' })).toBeVisible();
    expect(page.url()).not.toContain('tamal_pair_');
  });

  test('a QR opened on a tablet already paired says why nothing changes', async ({ page }) => {
    await pairByLink(page);
    await page.goto(`/p#${DEMO.pairs}`);
    await expect(page.getByText(/^Esta tablet ya está vinculada a Centro\./)).toBeVisible();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  });

  test('scans the QR with the camera', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium plays a fake camera file');
    await page.goto('/');
    await page.getByRole('button', { name: 'Escanear el QR' }).click();
    await expect(page.getByRole('heading', { name: 'Taquería El Güero, Centro' })).toBeVisible({
      timeout: 15_000,
    });
  });
});

test.describe('the PIN (contract 5.7)', () => {
  test.describe.configure({ timeout: 150_000 }); // waits of 30 s on a loaded runner (#1345)
  test('a right PIN opens the tablet; locking asks again', async ({ page }) => {
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
    // The chip waits for an answer of the server (#1345).
    await expect(page.getByText('Con internet', { exact: true })).toBeVisible({ timeout: 30_000 });
    await lockTablet(page);
  });

  test('five wrong PINs make that person wait a minute; others still get in', async ({ page }) => {
    await pairByLink(page);
    await enter(page, 'Ana', '0000', { lands: false });
    await expect(page.getByText('PIN incorrecto. Te quedan 4 intentos.')).toBeVisible();
    for (let i = 0; i < 4; i += 1) await typePin(page, '0000');
    await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
    await expect(page.getByRole('timer')).toHaveText(
      /^Ana puede intentar de nuevo en(1:00 min|\d{1,2} segundos)$/,
    );
    await expect(page.locator('.lock-pad:not(.lock-pad-resting) .pin-key').first()).toBeDisabled();
    // The wait survives a restart of the app.
    await page.reload();
    await page.getByRole('button', { name: /^Ana / }).click();
    await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
    await enter(page, 'Beto', '2222');
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
  });

  test('works with no network: PINs are checked on the tablet', async ({ page }) => {
    await pairByLink(page);
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await expect(page.getByText('Sin internet: puedes entrar con tu PIN.')).toBeVisible();
    await enter(page, 'Beto', '2222');
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
    // TM-1568: one "Sin internet" chip, the sync chip's (design 9).
    await expect(page.getByRole('button', { name: 'Sin internet · se guarda aquí' })).toBeVisible();
    await expect(page.getByText('Sin internet: la tablet sigue funcionando.')).toHaveCount(0);
  });

  test('a tablet 6 minutes behind, past the first-token window, keeps selling (#1798)', async ({
    page,
  }) => {
    let pulls = 0;
    page.on('response', (r) => {
      if (new URL(r.url()).pathname === '/v1/pos/sync/pull' && r.ok()) pulls += 1;
    });
    await pairByLink(page);
    // The tablet's clock runs 6 minutes behind, past the 5 minutes a first token is given in
    // (the tablet's line is 4.5 minutes, `CLOCK_RIGHT_MS`). TM-2153: the tablet measured the gap
    // (the pull answers), so the PIN session is stamped on the server's clock and gets its
    // token; the note still says the hour is wrong. No reload: right after one the sync may
    // restart and drop its first answers, and a clock not measured yet asks for the PIN.
    await page.clock.setSystemTime(Date.now() - 6 * 60_000);
    const from = pulls;
    await expect.poll(() => pulls - from, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const given = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/v1/pos/sessions' && r.status() === 201,
    );
    await enter(page, 'Marisol', '1111');
    await given;
    const note = page.getByTestId('clock-note');
    await expect(note).toContainText('La hora de esta tablet está mal (atrasada 6 min).');
    await expect(note).toContainText('Tus ventas se guardan con la hora correcta.');
    await expect(page.getByRole('heading', { name: 'Hola, Marisol', exact: true })).toBeVisible();
    await expect(page.getByText('Escribe tu PIN de nuevo.')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);
  });

  test('a PIN typed too long ago for the server, on a right clock, asks for the PIN again', async ({
    page,
  }) => {
    // The tablet measures the server's clock first (a pull answer): it is right.
    const measured = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/v1/pos/sync/pull' && r.ok(),
    );
    await pairByLink(page);
    await measured;
    // No sync while the PIN is typed (nothing measures the clock again), and the token request
    // waits, as on a slow link, until the PIN is more than 5 minutes old to the server.
    const syncs = (url: URL) => /^\/v1\/pos\/(sync|snapshot)/.test(url.pathname);
    let cut = 0;
    await page.route(syncs, (route) => {
      cut += 1;
      return route.abort('internetdisconnected');
    });
    // the sync sends one request at a time: once one is cut, no pull sent before it can still
    // answer on the clock set back below (it would measure that clock as 6 minutes off)
    await expect.poll(() => cut, { timeout: 30_000 }).toBeGreaterThan(0);
    let held: () => Promise<void> = () => Promise.resolve();
    const asked = new Promise<void>((resolve) => {
      void page.route('**/v1/pos/sessions', (route) => {
        held = () => route.continue();
        resolve();
      });
    });
    await page.clock.setSystemTime(Date.now() - 6 * 60_000);
    await enter(page, 'Marisol', '1111', { lands: false });
    await asked;
    // The tablet's clock is right again when the server answers: the PIN itself is too old.
    await page.clock.setSystemTime(Date.now());
    await page.unroute(syncs);
    await held();
    await expect(page.getByText('Escribe tu PIN de nuevo.')).toBeVisible();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    await expect(page.getByTestId('clock-note')).toHaveCount(0);
  });

  test('locks after 3 minutes without a touch', async ({ page }) => {
    await page.clock.install();
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await expect(page.getByText('Con internet', { exact: true })).toBeVisible({ timeout: 30_000 });
    // No request in flight while the fake clock jumps (its 15 s request timeout would fire).
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    for (let s = 0; s < 170; s += 10) await page.clock.runFor(10_000);
    await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
    for (let s = 0; s < 20; s += 10) await page.clock.runFor(10_000);
    await expect(
      page.getByText('La tablet se bloqueó porque nadie la usó. Escribe tu PIN para seguir.'),
    ).toBeVisible();
  });
});

test.describe('un-pairing (contract 5.8)', () => {
  test('a tablet a manager un-paired says so at its next sync', async ({ page, request }) => {
    const deviceId = await pairByLink(page);
    const gone = await request.delete(`/v1/devices/${deviceId}`, {
      headers: { Authorization: 'Bearer mock-manager' },
    });
    expect(gone.status()).toBe(204);
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Vincular de nuevo' })).toBeVisible();
  });
});
