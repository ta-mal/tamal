import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, navigation, PLACES, signInAs, SIZE_NAMES, SIZES } from '../fixtures';
import {
  apiError,
  CODE,
  DEVICE_NAME,
  enterAs,
  needsARestart,
  openDiagnostics,
  pairDevice,
  staffCard,
  stickingOut,
  test,
  tooSmall,
  typeCode,
  unpairOnTheServer,
} from './device';

/**
 * Pairing a device (#141), in a real browser against the real mock API: the code, the first
 * download, and everything that can go wrong on the way. What the mock cannot say (a wrong
 * code, a device that was un-paired) the test says in the server's place, with the contract's
 * own error body.
 */

/** Where the pairing form says what went wrong (the toasts have a region of their own). */
const formAlert = (page: Page) => page.locator('.pair-form').getByRole('alert');

for (const size of SIZE_NAMES) {
  test.describe(`${size} (${SIZES[size].width}x${SIZES[size].height})`, () => {
    test.use({ viewport: SIZES[size] });

    test('a code pairs the device, it downloads, and the lock screen shows the people', async ({
      page,
    }) => {
      await page.goto('/vincular');
      await expect(page.getByRole('heading', { level: 1, name: es.pairing.title })).toBeVisible();
      const submit = page.getByRole('button', { name: es.pairing.submit });
      // Nothing to send until there are six digits.
      await page.getByLabel(es.pairing.codeLabel).fill('4829');
      await expect(submit).toBeDisabled();
      expect(await stickingOut(page), 'sticking out: the code').toEqual([]);
      expect(await tooSmall(page), 'too small: the code').toEqual([]);

      await typeCode(page);
      await expect(
        page.getByRole('heading', { level: 1, name: es.pairing.readyTitle }),
      ).toBeVisible();
      // Each step is said in words, done or not, for someone who cannot see a tick.
      const steps = page.getByRole('list', { name: es.pairing.stepsLabel }).getByRole('listitem');
      await expect(steps).toHaveCount(3);
      await expect(steps.nth(0)).toContainText(DEVICE_NAME);
      await expect(steps.nth(1)).toContainText(/\d+ platillos, \d+ mesas y \d+ personas/);
      for (const step of await steps.all()) await expect(step).toContainText(es.pairing.stepDone);
      expect(await stickingOut(page), 'sticking out: ready').toEqual([]);
      expect(await tooSmall(page), 'too small: ready').toEqual([]);

      await page.getByRole('button', { name: es.pairing.continue }).click();
      await expect(page).toHaveURL('/entrar');
      for (const who of ['ana', 'beto', 'chuy', 'marisol'] as const) {
        await expect(staffCard(page, who)).toBeVisible();
      }
      await expect(page.getByText(es.lock.footer(DEVICE_NAME, 'Centro'))).toBeVisible();
    });
  });
}

test.describe('pairing', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('a browser that is not paired opens on the account sign-in, which leads to pairing', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page).toHaveURL('/entrar');
    await page.getByRole('link', { name: es.signIn.pairThisDevice }).click();
    await expect(page).toHaveURL('/vincular');
    // And back: an owner who wants their account, not a point of sale.
    await page.getByRole('link', { name: es.pairing.account }).click();
    await expect(page).toHaveURL('/entrar');
    await expect(page.getByRole('heading', { level: 1, name: es.signIn.title })).toBeVisible();
  });

  test('the device sends its token to the POS calls only, and keeps it out of plain storage', async ({
    page,
  }) => {
    const sent: { url: string; authorization: string | undefined }[] = [];
    page.on('request', (request) => {
      if (request.method() === 'OPTIONS' || !request.url().includes('/v1/')) return;
      sent.push({ url: request.url(), authorization: request.headers().authorization });
    });
    await pairDevice(page);
    await page.waitForResponse(/\/v1\/pos\/sync\/pull/);

    // Trading the code carries no token: the code is the credential.
    expect(sent.find(({ url }) => url.endsWith('/v1/devices/pair'))?.authorization).toBeUndefined();
    const pos = sent.filter(({ url }) => url.includes('/v1/pos/'));
    expect(pos.length).toBeGreaterThan(1);
    for (const call of pos) expect(call.authorization).toBe('Bearer mock-device-token');
    // Nothing else carries it.
    for (const call of sent.filter(({ url }) => !url.includes('/v1/pos/'))) {
      expect(call.authorization ?? '').not.toContain('mock-device-token');
    }

    // In a browser the credential is encrypted with a key the page cannot read, in IndexedDB.
    const storage = await page.evaluate(async () => {
      const plain =
        JSON.stringify(Object.entries(localStorage)) +
        JSON.stringify(Object.entries(sessionStorage));
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('tamal-secrets');
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('no database'));
        };
      });
      const read = (key: string) =>
        new Promise<unknown>((resolve) => {
          const request = db.transaction('values').objectStore('values').get(key);
          request.onsuccess = () => {
            resolve(request.result);
          };
        });
      const key = (await read('#key')) as CryptoKey;
      const sealed = (await read('deviceCredential')) as { data: ArrayBuffer };
      return {
        plain,
        keyExtractable: key.extractable,
        keyAlgorithm: key.algorithm.name,
        sealedText: new TextDecoder('latin1').decode(sealed.data),
      };
    });
    expect(storage.plain).not.toContain('mock-device-token');
    expect(storage.keyExtractable).toBe(false);
    expect(storage.keyAlgorithm).toBe('AES-GCM');
    expect(storage.sealedText).not.toContain('mock-device-token');
    expect(storage.sealedText.length).toBeGreaterThan(50);
  });

  test('a code the server does not know is refused in words, and can be typed again', async ({
    page,
  }) => {
    await page.route(/\/v1\/devices\/pair$/, (route) =>
      route.fulfill(apiError(404, 'not_found', 'No lo encontramos.')),
    );
    await page.goto('/vincular');
    await typeCode(page, '000000');
    await expect(formAlert(page)).toContainText(es.pairing.errors.invalidCode);
    // The code is cleared (it is no good), the name is kept, and nothing was paired.
    await expect(page.getByLabel(es.pairing.codeLabel)).toHaveValue('');
    await expect(page.getByLabel(es.pairing.nameLabel)).toHaveValue(DEVICE_NAME);

    await page.unroute(/\/v1\/devices\/pair$/);
    await typeCode(page);
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.readyTitle }),
    ).toBeVisible();
  });

  test('a code that expired or was used says so', async ({ page }) => {
    await page.route(/\/v1\/devices\/pair$/, (route) =>
      route.fulfill(apiError(409, 'conflict', 'El código ya se usó.')),
    );
    await page.goto('/vincular');
    await typeCode(page);
    await expect(formAlert(page)).toContainText(es.pairing.errors.usedCode);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: es.pairing.title })).toBeVisible();
  });

  test('with no network nothing is paired, the code is kept, and it works when the network is back', async ({
    page,
  }) => {
    await page.goto('/vincular');
    await page.route(/\/v1\//, (route) => route.abort());
    await typeCode(page);
    await expect(formAlert(page)).toContainText(es.pairing.errors.offline);
    await expect(page.getByLabel(es.pairing.codeLabel)).toHaveValue(CODE);
    await expect(page.locator('.conn')).toContainText(es.connection.serverUnreachable);

    await page.unroute(/\/v1\//);
    await page.getByRole('button', { name: es.pairing.submit }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.readyTitle }),
    ).toBeVisible();
  });

  test('a download that is cut goes on by itself after a restart: there is no half-paired device', async ({
    page,
    browserName,
  }) => {
    needsARestart(browserName);
    let pairings = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/v1/devices/pair')) pairings += 1;
    });
    await page.route(/\/v1\/pos\/snapshot/, (route) => route.abort());
    await page.goto('/vincular');
    await typeCode(page);
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.preparingTitle }),
    ).toBeVisible();
    await expect(page.getByText(es.pairing.waitingNetwork)).toBeVisible();
    await expect(page.getByRole('button', { name: es.pairing.retry })).toBeVisible();

    // The app is closed and opened again, still with no way to the snapshot.
    await page.goto('/');
    await expect(page).toHaveURL('/vincular');
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.preparingTitle }),
    ).toBeVisible();
    // Not the code again, and no way into a device with nothing on it.
    await expect(page.getByLabel(es.pairing.codeLabel)).toHaveCount(0);
    await page.goto('/entrar');
    await expect(page).toHaveURL('/vincular');

    // The network is back: it finishes without anyone typing anything.
    await page.unroute(/\/v1\/pos\/snapshot/);
    await page.getByRole('button', { name: es.pairing.retry }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.readyTitle }),
    ).toBeVisible();
    expect(pairings).toBe(1);
  });

  test('a paired device opens on its lock screen, and its device check is behind a PIN', async ({
    page,
    browserName,
  }) => {
    needsARestart(browserName);
    await pairDevice(page);
    await page.goto('/');
    await expect(page).toHaveURL('/entrar');
    await expect(staffCard(page, 'ana')).toBeVisible();
    await page.goto('/diagnostico');
    await expect(page).toHaveURL('/entrar');
    // The pairing screen has nothing to do on a device that is ready.
    await page.goto('/vincular');
    await expect(page).toHaveURL('/entrar');

    // With a PIN, the device check opens, and the server's address cannot be changed there.
    await page.goto('/entrar');
    await enterAs(page, 'marisol');
    await openDiagnostics(page);
    await page.getByText(es.settings.title).click();
    await expect(page.getByLabel(es.settings.apiUrl)).toHaveAttribute('readonly', '');
    await expect(page.getByText(es.settings.apiUrlPaired)).toBeVisible();
  });
});

test.describe('a device that a manager un-paired', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('is locked, says why, keeps what was not sent, and can be paired again', async ({
    page,
    browserName,
  }) => {
    needsARestart(browserName);
    await pairDevice(page);
    await enterAs(page, 'marisol');
    // A change that the server never received: a test order, saved on the device.
    await openDiagnostics(page);
    await page.locator('.diag-item').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await page.getByRole('link', { name: es.common.back }).click();
    await expect(navigation(page)).toBeVisible();

    await unpairOnTheServer(page);
    // Nobody chose to leave: the device locks by itself and explains.
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.revokedTitle }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL('/entrar');
    await expect(page.getByText(es.pairing.revokedPending(1))).toBeVisible();
    await expect(navigation(page)).toHaveCount(0);

    // It stays locked after a restart, with no people to choose and no PIN pad.
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.revokedTitle }),
    ).toBeVisible();
    await expect(page.getByRole('list', { name: es.lock.staffLabel })).toHaveCount(0);
    await page.goto('/venta/mesas');
    await expect(page).toHaveURL('/entrar');

    // Asking again while the server still refuses changes nothing.
    await page.getByRole('button', { name: es.pairing.recheck }).click();
    await expect(page.getByText(es.pairing.stillRevoked)).toBeVisible();

    // Paired again with a new code, to the same location: the change is still there.
    await page.unroute(/\/v1\/pos\//);
    await page.getByRole('link', { name: es.pairing.pairAgain }).click();
    await expect(page).toHaveURL('/vincular');
    await expect(page.getByText(es.pairing.pendingWarning(1, 'Centro'))).toBeVisible();
    await typeCode(page, '555666');
    // Its data never left: there is nothing to download, and it is a point of sale again.
    await enterAs(page, 'marisol');
    await openDiagnostics(page);
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
  });

  test('comes back by itself when the server knows it again', async ({ page }) => {
    await pairDevice(page);
    await unpairOnTheServer(page);
    await expect(
      page.getByRole('heading', { level: 1, name: es.pairing.revokedTitle }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(es.pairing.revokedNothingPending)).toBeVisible();

    await page.unroute(/\/v1\/pos\//);
    await page.getByRole('button', { name: es.pairing.recheck }).click();
    await expect(page.getByText(es.pairing.restored)).toBeVisible();
    await expect(staffCard(page, 'ana')).toBeVisible();
  });

  test('one refusal that is not the contract (a proxy page) locks nothing', async ({ page }) => {
    await pairDevice(page);
    await page.route(/\/v1\/pos\//, (route) =>
      route.fulfill({
        status: 401,
        contentType: 'text/html',
        headers: { 'access-control-allow-origin': '*' },
        body: '<h1>Sign in to the Wi-Fi</h1>',
      }),
    );
    const refused = page.waitForResponse(/\/v1\/pos\/sync\/pull/);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await refused;
    await page.waitForTimeout(500);
    await expect(staffCard(page, 'ana')).toBeVisible();
    await expect(page.getByRole('heading', { name: es.pairing.revokedTitle })).toHaveCount(0);
  });
});

test.describe('the back office: the paired devices of the restaurant', () => {
  test.use({ viewport: SIZES.desktop });

  test('a manager makes a code, and that code pairs a device', async ({ page }) => {
    await signInAs(page, 'manager');
    await page.goto('/dispositivos/vinculados');
    await expect(page.getByRole('button', { name: es.pairedDevices.add })).toBeVisible();
    const devices = page.getByRole('list', { name: es.pairedDevices.listLabel });
    await expect(devices.getByRole('listitem').first()).toBeVisible();

    await page.getByRole('button', { name: es.pairedDevices.add }).click();
    const sheet = page.getByRole('dialog', { name: es.pairedDevices.codeTitle });
    await sheet.getByRole('button', { name: es.pairedDevices.generate }).click();
    // Shown in two groups of three, and spoken digit by digit.
    const groups = sheet.locator('.pair-code-digits span[aria-hidden]');
    await expect(groups).toHaveText([/^\d{3}$/, /^\d{3}$/]);
    await expect(sheet.getByText(/Vence en \d+:\d\d/)).toBeVisible();
    const code = (await groups.allInnerTexts()).join('');
    await expect(sheet.locator('.pair-code-digits .sr-only')).toHaveText(
      es.pairedDevices.codeSpoken(code),
    );
    await sheet.getByRole('button', { name: es.pairedDevices.done }).click();

    // On the new device (here, the same browser): that code.
    await page.goto('/vincular');
    await typeCode(page, code);
    // Where the manager's own look at the POS had already brought the location's data and
    // the browser kept it (Chromium), there is nothing to download. Where it did not, the
    // download is shown first.
    const ready = page.getByRole('button', { name: es.pairing.continue });
    await expect(ready.or(staffCard(page, 'marisol'))).toBeVisible();
    if (await ready.isVisible()) await ready.click();
    // A device that became a point of sale does not keep the manager's account open: it is
    // on its lock screen.
    await expect(page).toHaveURL('/entrar');
    await expect(staffCard(page, 'marisol')).toBeVisible();
    await expect(navigation(page)).toHaveCount(0);
  });

  test('a manager un-pairs a device after being told what happens', async ({ page }) => {
    await signInAs(page, 'manager');
    await page.goto('/dispositivos/vinculados');
    const first = page
      .getByRole('list', { name: es.pairedDevices.listLabel })
      .getByRole('listitem')
      .first();
    const name = await first.getByRole('heading').innerText();
    const revoked = page.waitForRequest(
      (request) =>
        request.method() === 'DELETE' && /\/v1\/devices\/[0-9a-f-]+$/.test(request.url()),
    );
    await first.getByRole('button', { name: es.pairedDevices.unpairLabel(name) }).click();
    const sheet = page.getByRole('dialog', { name: es.pairedDevices.unpairTitle(name) });
    await expect(sheet.getByText(es.pairedDevices.unpairBody)).toBeVisible();
    await sheet.getByRole('button', { name: es.pairedDevices.unpairConfirm }).click();
    await revoked;
    await expect(page.getByText(es.pairedDevices.unpaired(name))).toBeVisible();
  });

  test('a waiter does not see the devices at all', async ({ page }) => {
    await signInAs(page, 'waiter');
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.waiter);
    await page.goto('/dispositivos/vinculados');
    await expect(page.getByRole('heading', { name: es.states.forbiddenTitle })).toBeVisible();
  });
});
