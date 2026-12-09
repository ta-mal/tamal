import { es } from '../src/strings';
import { expect, navigation, PLACES, signInAs, SIZES, test } from './fixtures';

/** What the frame does when things go wrong: no network, no server, a screen that breaks. */

test.use({ viewport: SIZES.tabletLandscape });

test.describe('the connection bar', () => {
  test('says when the device has no network, and when it is back', async ({ page, context }) => {
    await signInAs(page, 'waiter');
    const bar = page.locator('.conn');
    await expect(bar).toHaveCount(0);
    await expect(page.getByText(es.connection.online)).toBeVisible();

    await context.setOffline(true);
    await expect(bar).toContainText(es.connection.offline);
    await expect(page.getByText(es.connection.online)).toBeHidden();
    // Everything already on the device keeps working.
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.waiter);

    await context.setOffline(false);
    await expect(bar).toContainText(es.connection.restored);
    await expect(bar).toHaveCount(0, { timeout: 6000 });
  });

  test('tells a server that does not answer apart, and "Reintentar" asks again', async ({
    page,
  }) => {
    // An owner also sells: the device takes its snapshot and pulls. Wait for that first, or a
    // call of it that was on its way would bring the connection back before anyone retries.
    const inStep = page.waitForResponse(/\/v1\/pos\/sync\/pull/);
    await signInAs(page, 'owner');
    await inStep;
    await page.route(/\/v1\//, (route) => route.abort());
    // The app comes back to the front (a tablet waking up): it checks the server, and the
    // device starts a pull. The pull reads the local database before it asks, so it can leave
    // a moment after the check has already failed. It has to fail too before the server
    // "comes back": a pull still on its way would bring the connection back by itself, and
    // there would be nothing left to retry. (Seen in CI once the floor, which reads the same
    // database, was the screen an owner lands on.)
    const pullFailed = page
      .waitForEvent('requestfailed', (request) => request.url().includes('/v1/pos/sync/pull'))
      // Never happened, and the page is gone: that was the other answer below.
      .catch(() => null);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const bar = page.locator('.conn');
    await expect(bar).toContainText(es.connection.serverUnreachable);
    // Or no pull at all, when the device already knew: half a second is long for it to start
    // one, and short of the two seconds after which the app asks again by itself.
    await Promise.race([pullFailed, page.waitForTimeout(500)]);

    await page.unroute(/\/v1\//);
    await bar.getByRole('button', { name: es.connection.retry }).click();
    await expect(bar).toContainText(es.connection.restored);
  });

  test('is on the sign-in screen too, where a wrong server address shows first', async ({
    page,
  }) => {
    await page.route(/\/v1\//, (route) => route.abort());
    await page.goto('/entrar');
    await page.getByRole('button', { name: new RegExp(`^${es.roles.owner}`) }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'No pudimos entrar' })).toBeVisible();
    await expect(page.locator('.conn')).toContainText(es.connection.serverUnreachable);
    // Still on the sign-in, and the way to fix the address is one tap away.
    await expect(page).toHaveURL('/entrar');
    await page.getByRole('link', { name: es.account.diagnostics }).click();
    await expect(page).toHaveURL('/diagnostico');
  });
});

test.describe('a screen that cannot load', () => {
  test('says so inside the frame, and the rest of the app keeps working', async ({ page }) => {
    await signInAs(page, 'owner');
    // From now on no new code arrives: the module that is opened next was never downloaded.
    await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
    await navigation(page).getByRole('link', { name: 'Reportes' }).click();
    await expect(page.getByRole('heading', { name: es.states.loadFailedTitle })).toBeVisible();
    await expect(page.getByRole('button', { name: es.states.reload })).toBeVisible();
    // The navigation is still there, and a screen that was already loaded still opens.
    await navigation(page).getByRole('link', { name: 'Mesas' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Mesas' })).toBeVisible();
  });
});

test.describe('the diagnostics screen', () => {
  test('is reached from the account menu and runs the device check of the stack proof', async ({
    page,
  }) => {
    await signInAs(page, 'manager');
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    await page.getByRole('link', { name: es.account.diagnostics }).click();
    await expect(page).toHaveURL('/diagnostico');
    await expect(page.getByRole('heading', { level: 1, name: es.proofTag })).toBeVisible();

    // It downloaded the menu, stored it in SQLite (WebAssembly, in a worker) and shows it.
    await expect(page.getByText(es.status.upToDate)).toBeVisible();
    const dish = page.locator('.diag-item').first();
    await dish.click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await expect(page.getByText(/Último toque guardado en \d+ ms/)).toBeVisible();

    // A browser cannot print, and says so instead of failing silently.
    await page.getByRole('button', { name: es.order.print }).click();
    await expect(page.getByText(es.print.noPrinter)).toBeVisible();

    await page.getByRole('link', { name: es.common.back }).click();
    await expect(page).toHaveURL('/venta/mesas');
  });

  test('is open before anyone signs in: it is where the server address is set', async ({
    page,
  }) => {
    await page.goto('/diagnostico');
    await expect(page.getByRole('heading', { level: 1, name: es.proofTag })).toBeVisible();
    await page.getByText(es.settings.title).click();
    await expect(page.getByLabel(es.settings.apiUrl)).toBeVisible();
  });
});

test.describe('the content security policy of the build', () => {
  test('lets the whole app run and reports no violation', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
    });
    await signInAs(page, 'owner');
    await page.goto('/inventario/conteos');
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    await page.getByRole('link', { name: es.account.diagnostics }).click();
    await expect(page.getByText(es.status.upToDate)).toBeVisible();
    expect(violations).toEqual([]);
    const policy = page.locator('meta[http-equiv="Content-Security-Policy"]');
    await expect(policy).toHaveAttribute('content', /script-src 'self'/);
  });
});
