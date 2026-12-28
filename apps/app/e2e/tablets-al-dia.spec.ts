import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  leaveOrder,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1927 (proposed, "tablets-al-dia"; waiter loop r77): at closing Laura (Marisol, a manager)
 * asks "¿todo al día?" of every tablet, not only the one in her hand. A tap on her sync chip
 * shows each tablet of the location as the server last heard from it. Here Ana's tablet sells a
 * dish whose push never gets through (`keepSalesOnTablet`: the sale stays on it, and its pulls
 * tell the server "1 sin subir"), then goes off the network; Laura's panel says "1 tablet sin
 * subir ventas". Both tablets carry this test's own `X-Mock-Scope`, so the list holds these two
 * alone on the shared mock. What Ana sells never reaches the mock.
 */

const DISH = 'Gringa de pastor';
const opened: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of opened.splice(0)) {
    for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
});

async function tablet(browser: Browser, baseURL: string | undefined, scope: string) {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
    extraHTTPHeaders: { 'x-mock-scope': scope },
  });
  opened.push(context);
  return context.newPage();
}

const panel = (page: Page) => page.getByRole('region', { name: 'Tablets de la sucursal' });

test('Laura sees that another tablet went off with a sale it never uploaded', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const scope = randomUUID();

  const laura = await tablet(browser, baseURL, scope);
  await pairByLink(laura);
  await enter(laura, 'Marisol', '1111');

  const ana = await tablet(browser, baseURL, scope);
  const label = await giveOwnTable(ana);
  await keepSalesOnTablet(ana);
  await pairByLink(ana);
  await enter(ana, 'Ana', '3333');

  // Before the sale both tablets are up to date: one tap on Laura's chip says so.
  await laura.getByRole('button', { name: 'Al día', exact: true }).click();
  await expect(panel(laura).getByTestId('tablets-row')).toHaveCount(2);
  // (a push empties a tablet's report until its next pull: the panel asks again every 15 s)
  await expect(panel(laura).getByTestId('tablets-summary')).toHaveText('Todas las tablets al día', {
    timeout: 40_000,
  });
  await expect(panel(laura).getByText('Tablet de prueba · esta tablet')).toBeVisible();

  // Ana sells a dish; its push fails, so the sale waits on her tablet and her pulls say so.
  await ana
    .locator('.pos-table', { has: ana.locator('.pos-table-label', { hasText: label }) })
    .click();
  await orderOpened(ana);
  const menu = ana.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(DISH);
  await tapDish(menu.getByRole('button', { name: new RegExp(DISH) }));
  await expect(ana.getByRole('region', { name: 'Pedido' })).toContainText(DISH);
  await leaveOrder(ana);
  await keptSalesSettled(ana);
  await expect(ana.getByTestId('outbox-count')).toHaveText('1 sin subir');
  // A waiter's chip is no button: the other tablets are a manager's question.
  await expect(ana.getByRole('button', { name: 'No se pudo sincronizar' })).toHaveCount(0);
  // A pull after the sale told the server; then her tablet goes off the network.
  await ana.waitForResponse(
    (r) => r.url().includes('/v1/pos/sync/pull') && r.url().includes('outbox_count=1') && r.ok(),
    { timeout: 30_000 },
  );
  await ana.context().setOffline(true);

  // Laura's open panel asks again by itself (every 15 s).
  await expect(panel(laura).getByTestId('tablets-summary')).toHaveText(
    '1 tablet sin subir ventas',
    { timeout: 40_000 },
  );
  const anas = panel(laura).getByTestId('tablets-row').filter({ hasText: '1 sin subir' });
  await expect(anas).toHaveCount(1);
  await expect(anas).toContainText('Tablet de prueba');
  await expect(anas).not.toContainText('esta tablet');
  await expect(panel(laura).getByTestId('tablets-row').filter({ hasText: 'Al día' })).toHaveCount(
    1,
  );

  // Escape (or a tap outside it) closes it.
  await laura.keyboard.press('Escape');
  await expect(panel(laura)).toHaveCount(0);

  // Open when the network goes, it is closed for good: back online it does not pop up again.
  await laura.getByRole('button', { name: 'Al día', exact: true }).click();
  await expect(panel(laura)).toBeVisible();
  await laura.context().setOffline(true);
  await expect(laura.getByRole('button', { name: 'Sin internet · se guarda aquí' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(panel(laura)).toHaveCount(0);
  await laura.context().setOffline(false);
  await expect(laura.getByRole('button', { name: 'Al día', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(panel(laura)).toHaveCount(0);
});
