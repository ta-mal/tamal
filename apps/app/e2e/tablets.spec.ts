import { type BrowserContext, expect, type Page, test } from './scoped';
import { openPlace } from './shell-helpers';

/** The manager makes a QR for `name`; gives its text. */
async function makeQr(page: Page, name: string): Promise<string> {
  await page.getByLabel('Nombre de la tablet').fill(name);
  const made = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pairing-codes'));
  await page.getByRole('button', { name: 'Crear QR' }).click();
  const { qr_text: qrText } = (await (await made).json()) as { qr_text: string };
  return qrText;
}

/**
 * A second page opens the QR and pairs. A page in the same context is the same tablet (it keeps
 * its pairing): a second tablet in one test passes the context of its own.
 */
async function pairWith(
  page: Page,
  qrText: string,
  context: BrowserContext = page.context(),
): Promise<Page> {
  const tablet = await context.newPage();
  await tablet.goto(new URL(qrText).pathname + new URL(qrText).hash);
  await tablet.getByRole('button', { name: 'Vincular', exact: true }).click();
  await expect(tablet.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  return tablet;
}

/** The manager makes a QR for `name`, and a second page pairs with it. */
async function pairNamed(page: Page, name: string): Promise<Page> {
  return pairWith(page, await makeQr(page, name));
}

const unique = (what: string) => `${what} ${Math.random().toString(36).slice(2, 6)}`;

test.describe("the manager's tablets (contract 5.8)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    // The first look must land before a tablet pairs: a tablet the first look already holds is
    // not "new", and on a loaded runner that look can come after the pairing.
    await expect(page.getByText('Cargando las tablets…')).toHaveCount(0);
  });

  test('a tablet that pairs with the QR on screen shows up in the list', async ({ page }) => {
    const name = unique('Barra');
    await pairNamed(page, name);
    // The list looks again while the QR is on screen.
    await expect(page.getByText(`“${name}” quedó vinculada.`)).toBeVisible({ timeout: 10_000 });
    // A QR pairs one tablet: it closes once its tablet shows up.
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
    await expect(page.getByRole('img', { name: /Escanea este QR/ })).toHaveCount(0);
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row.getByText('Nueva', { exact: true })).toBeVisible();
    await expect(row.getByText(/^Vinculada el \d{1,2} [a-z]{3} \d{4}, \d{2}:\d{2}$/)).toBeVisible();
    // What the device said it is (#947), so a device that is not the one meant stands out.
    await expect(
      row.getByText(/^Dice ser (Navegador|Android|iPad o iPhone|Mac|Windows) · app \S+/),
    ).toBeVisible();
  });

  test('closing the QR after its tablet paired still shows the tablet and says so', async ({
    page,
  }) => {
    const name = unique('Barra');
    // Every answer that holds the tablet waits for the click, so no poll can show it (and close
    // the QR) before the click, however slow the runner: the look that follows the click (the QR
    // closing) is the one that finds it.
    let released = false;
    let release: () => void = () => undefined;
    const open = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/v1/devices',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const answer = await route.fetch();
        if (!released && (await answer.text()).includes(name)) await open;
        return route.fulfill({ response: answer });
      },
    );
    await pairNamed(page, name);
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
    released = true;
    release();
    // Other tests share this mock, so the note may name another new tablet: only its shape is
    // pinned here (the next test pins which one).
    await expect(page.getByText(/quedó vinculada\.$/)).toBeVisible({ timeout: 10_000 });
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row.getByText('Nueva', { exact: true })).toBeVisible();
  });

  test("another tablet that pairs as the QR closes does not replace its tablet's note", async ({
    page,
  }) => {
    const name = unique('Barra');
    const other = unique('Otra');
    // The look that closes the QR also finds another tablet (another manager's, or another test
    // on this shared mock): every look after the one that holds ours has one more tablet, on its
    // last page (the shared mock's list is several pages long).
    let ours = false;
    let after = false;
    const otherId = crypto.randomUUID();
    await page.route(
      (url) => url.pathname === '/v1/devices',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const answer = await route.fetch();
        const body = (await answer.json()) as {
          items: { id: string; name: string; pairing_code_id?: string | null }[];
          next_cursor?: string | null;
        };
        if (body.items.some((d) => d.name === name)) ours = true;
        if ((body.next_cursor ?? null) === null) {
          if (after && body.items[0] !== undefined) {
            body.items.push({ ...body.items[0], id: otherId, name: other, pairing_code_id: null });
          }
          if (ours) after = true;
        }
        return route.fulfill({ response: answer, json: body });
      },
    );
    await pairNamed(page, name);
    const note = page.getByText(`“${name}” quedó vinculada.`);
    await expect(note).toBeVisible({ timeout: 10_000 });
    const row = page.getByRole('listitem').filter({ hasText: other });
    await expect(row.getByText('Nueva', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(note).toBeVisible();
    await expect(page.getByText(`“${other}” quedó vinculada.`)).toHaveCount(0);
  });

  test('un-pairing one tablet as the QR tablet pairs still says the new one paired', async ({
    page,
    browser,
  }) => {
    const gone = unique('Caja');
    const name = unique('Barra');
    await pairNamed(page, gone);
    const row = page.getByRole('listitem').filter({ hasText: gone });
    await expect(row).toBeVisible({ timeout: 10_000 });
    const qrText = await makeQr(page, name);
    // The revoke waits and the polls meanwhile fail (held ones would use up the browser's
    // connections): the QR's tablet pairs before the reload that follows the un-pairing, which is
    // then the look that finds it.
    let release: () => void = () => undefined;
    const open = new Promise<void>((resolve) => {
      release = resolve;
    });
    let released = false;
    await page.route(
      (url) => url.pathname === '/v1/devices' || /^\/v1\/devices\/[^/]+$/.test(url.pathname),
      async (route) => {
        const request = route.request();
        if (request.method() === 'DELETE') await open;
        if (request.method() === 'GET' && !released) return route.abort('internetdisconnected');
        return route.fallback();
      },
    );
    await row.getByRole('button', { name: `Desvincular ${gone}` }).click();
    await row.getByRole('button', { name: 'Sí, desvincular' }).click();
    const { baseURL } = test.info().project.use;
    const second = await browser.newContext({
      locale: 'es-MX',
      ...(baseURL === undefined ? {} : { baseURL }),
    });
    try {
      await pairWith(page, qrText, second);
      released = true;
      release();
      await expect(page.getByText(`“${name}” quedó vinculada.`)).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('img', { name: /Escanea este QR/ })).toHaveCount(0);
    } finally {
      await second.close();
    }
  });

  test('un-pairing asks first; the tablet says so at its next sync', async ({ page }) => {
    const name = unique('Caja');
    const tablet = await pairNamed(page, name);
    // The list notices the tablet on its own (and closes the spent QR): no click races it.
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 10_000 });
    const unpair = row.getByRole('button', { name: `Desvincular ${name}` });

    // "Cancelar" and Escape keep it, and focus goes back to the row's button.
    await unpair.click();
    await expect(row.getByText(`¿Desvincular “${name}”?`)).toBeVisible();
    await expect(row.getByRole('button', { name: 'Cancelar' })).toBeFocused();
    await row.getByRole('button', { name: 'Cancelar' }).click();
    await expect(unpair).toBeFocused();
    await unpair.click();
    await page.keyboard.press('Escape');
    await expect(unpair).toBeFocused();

    await unpair.click();
    await row.getByRole('button', { name: 'Sí, desvincular' }).click();
    await expect(page.getByText(`“${name}” quedó desvinculada.`)).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeFocused();

    await tablet.reload();
    await expect(
      tablet.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' }),
    ).toBeVisible();
  });

  test('an un-pair answer that comes after sign-out does not sign out the next account', async ({
    page,
  }) => {
    const name = unique('Caja');
    await pairNamed(page, name);
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 10_000 });
    // The revoke is held: the manager signs out and in again before it answers `401`.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => /^\/v1\/devices\/[^/]+$/.test(url.pathname),
      async (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        await held;
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'unauthenticated', message: 'expired', message_es: 'Entra de nuevo.' },
          }),
        });
      },
    );
    await row.getByRole('button', { name: `Desvincular ${name}` }).click();
    await row.getByRole('button', { name: 'Sí, desvincular' }).click();
    await page.getByRole('button', { name: 'Salir' }).click();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    const answered = page.waitForResponse((r) => r.request().method() === 'DELETE');
    release();
    await answered;
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toHaveCount(0);
  });

  test('a retry that answers after sign-out does not sign out the next account', async ({
    page,
  }) => {
    let mode: 'offline' | 'held' | 'live' = 'offline';
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/v1/devices',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        if (mode === 'offline') return route.abort('internetdisconnected');
        if (mode === 'live') return route.fallback();
        await held;
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'unauthenticated', message: 'expired', message_es: 'Entra de nuevo.' },
          }),
        });
      },
    );
    await page.reload();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('alert')).toHaveText('No se pudo cargar la lista de tablets.', {
      timeout: 15_000,
    });
    mode = 'held';
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await page.getByRole('button', { name: 'Salir' }).click();
    mode = 'live';
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    const answered = page.waitForResponse(
      (r) =>
        r.request().method() === 'GET' &&
        new URL(r.url()).pathname === '/v1/devices' &&
        r.status() === 401,
    );
    release();
    await answered;
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toHaveCount(0);
  });

  test('a revoked tablet leaves the list at once, even when the reload is slow or fails', async ({
    page,
  }) => {
    const name = unique('Barra');
    await pairNamed(page, name);
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 10_000 });
    // From now on the list never answers (the reload after un-pairing, and the polls).
    await page.route(
      (url) => url.pathname === '/v1/devices',
      (route) =>
        route.request().method() === 'GET' ? route.abort('internetdisconnected') : route.fallback(),
    );
    await row.getByRole('button', { name: `Desvincular ${name}` }).click();
    await row.getByRole('button', { name: 'Sí, desvincular' }).click();
    await expect(page.getByText(`“${name}” quedó desvinculada.`)).toBeVisible();
    // The row is gone with the note, not left next to it, and focus is on the heading.
    await expect(page.getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeFocused();
  });

  test('focus does not wait for a reload that crosses a poll', async ({ page }) => {
    const name = unique('Mostrador');
    await pairNamed(page, name);
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 10_000 });
    // A QR on screen keeps the list polling; every list answer is now slow.
    await page.getByLabel('Nombre de la tablet').fill(unique('Otra'));
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await page.route(
      (url) => url.pathname === '/v1/devices',
      async (route) => {
        if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 3000));
        return route.fallback();
      },
    );
    await row.getByRole('button', { name: `Desvincular ${name}` }).click();
    const revoked = page.waitForResponse((r) => r.request().method() === 'DELETE');
    await row.getByRole('button', { name: 'Sí, desvincular' }).click();
    // The revoke itself is not slow; on a loaded runner its answer can take over 1.5 s, so the
    // clock starts when it lands. The reload it starts takes 3 s: focus must not wait for it.
    await revoked;
    // TODO: #1421 this 1.5 s bound failed once in a loaded 3-shard Firefox run.
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeFocused({
      timeout: 1500,
    });
  });

  test('a name already in the list is refused before a QR is made', async ({ page }) => {
    const name = unique('Mostrador');
    await pairNamed(page, name);
    await expect(page.getByRole('listitem').filter({ hasText: name })).toBeVisible({
      timeout: 10_000,
    });
    let asked = false;
    page.on('request', (r) => {
      if (r.url().endsWith('/v1/devices/pairing-codes')) asked = true;
    });
    await page.getByLabel('Nombre de la tablet').fill(` ${name.toUpperCase()} `);
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(
      page.getByText(`Ya hay una tablet llamada “${name}”. Usa otro nombre.`),
    ).toBeVisible();
    expect(asked).toBe(false);
  });

  test('a sign-in that ended sends the manager back to sign in', async ({ page }) => {
    await page.route(
      (url) => url.pathname === '/v1/devices',
      (route) =>
        route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'unauthenticated', message: 'expired', message_es: 'Entra de nuevo.' },
          }),
        }),
    );
    await page.reload();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('.shell-context')).toHaveCount(0);
  });

  test('the list asks the server for active tablets only (#653)', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (r.method() === 'GET' && url.pathname === '/v1/devices') asked.push(url.search);
    });
    await page.reload();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    await expect(page.getByText('Cargando las tablets…')).toHaveCount(0);
    expect(asked.length).toBeGreaterThan(0);
    for (const search of asked) expect(new URLSearchParams(search).get('active')).toBe('true');
  });

  test('a list that cannot load says so and can try again', async ({ page }) => {
    // Every list request fails (the client may retry a GET) until the manager taps the button.
    let offline = true;
    await page.route(
      (url) => url.pathname === '/v1/devices',
      (route) => (offline ? route.abort('internetdisconnected') : route.continue()),
    );
    await page.reload();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('alert')).toHaveText('No se pudo cargar la lista de tablets.', {
      timeout: 15_000,
    });
    offline = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    // This test's list is its own (see `scoped.ts`) and still empty: the list loaded.
    await expect(page.getByText(/^Todavía no hay tablets vinculadas/)).toBeVisible();
  });
});
