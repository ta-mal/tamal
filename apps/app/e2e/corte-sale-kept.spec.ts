import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1427: a sale closed in the open shift is in that shift's corte after the close, whatever the
 * sync does in between. These specs let the tablet push and pull as it does in a shop (no
 * `keepSalesOnTablet`): a pull after the close drops the closed orders from the tablet, and the
 * corte it prints must still list the sale and its payment method. The mock is shared and never
 * reset: the dish and the table are this test's own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function dishOfOwn(page: Page, price: number): Promise<string> {
  const name = unique('Cerveza');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return name;
}

/** Opens a $100.00 shift, sells one $45.00 dish and charges it in exact cash. */
async function shiftWithOneCashSale(page: Page): Promise<void> {
  const label = await giveOwnTable(page);
  const name = await dishOfOwn(page, 4500);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill('100');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
  await table(page, label).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$45.00');
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  // Sent: "Cobrar" before that asks about dishes not yet sent.
  await expect(page.getByText('Todo enviado')).toBeVisible();
  await page.getByRole('button', { name: 'Cobrar $45.00' }).click();
  await page
    .getByRole('dialog', { name: 'Cobrar' })
    .getByRole('button', { name: 'Exacto', exact: true })
    .click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
}

test.describe('the corte lists the shift sales (#1427)', () => {
  test('a cash sale of the open shift is in the corte right after the close and after a sync', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await shiftWithOneCashSale(page);
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $100.00').fill('1');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    const ticket = page.getByTestId('cash-ticket');
    await expect(page.getByTestId('result-expected')).toHaveText('$145.00');
    // Whenever the tablet pulls (it does so by itself every few seconds), the sale stays.
    await expect(ticket).toContainText('$45.00');
    await page.waitForTimeout(12_000);
    await expect(page.getByTestId('result-expected')).toHaveText('$145.00');
    await expect(ticket).toContainText('Efectivo');
    await expect(ticket).toContainText(/Cuentas cerradas\s+1/);
    await expect(ticket).not.toContainText(/Venta neta\s+\$0\.00/);
  });
});
