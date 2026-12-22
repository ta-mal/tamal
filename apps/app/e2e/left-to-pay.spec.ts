import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  openOrder,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1220: a partly paid table shows what is left to pay, not its whole total, on the floor tile,
 * the order's total line and the phone bar. The mock is shared and never reset: the dish has a
 * name no other run uses and the test sells on a table of its own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const cobrar = (page: Page) => page.locator('.pos-pay-button');

async function seat(page: Page, price: number, width: number, height: number): Promise<string> {
  await page.setViewportSize({ width, height });
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Agua ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  return label;
}

test.describe('a partly paid table shows what is left (#1220)', () => {
  test('$35.00 in 3 parts, one paid: the tile says Por cobrar $23.33, not $35.00', async ({
    page,
  }) => {
    const label = await seat(page, 3500, 1280, 800);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    await page
      .getByRole('dialog', { name: 'Dividir cuenta' })
      .getByRole('button', { name: '3 partes' })
      .click();
    await openPay(page, cobrar(page));
    const sheet = page.getByRole('dialog', { name: 'Cobrar' });
    await sheet.getByRole('button', { name: /Exacto/ }).click();
    await expect(page.getByRole('dialog', { name: 'Cobrado' })).toContainText(
      'Falta cobrar $23.33',
    );
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(page.getByTestId('order-due')).toHaveText('$23.33');
    await leaveOrder(page);
    const tile = table(page, label);
    await expect(tile).toContainText('Pago parcial');
    await expect(tile).toContainText('Por cobrar $23.33');
    await expect(tile).not.toContainText('$35.00');
  });

  test('on a phone the bar of the order says the same', async ({ page }) => {
    await seat(page, 3500, 390, 800);
    await openOrder(page);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    await page
      .getByRole('dialog', { name: 'Dividir cuenta' })
      .getByRole('button', { name: '3 partes' })
      .click();
    await expect(page.getByTestId('order-bar-amount')).toHaveText('$35.00');
    await openPay(page, cobrar(page));
    const sheet = page.getByRole('dialog', { name: 'Cobrar' });
    await sheet.getByRole('button', { name: /Exacto/ }).click();
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(page.getByTestId('order-bar-amount')).toHaveText('Por cobrar $23.33');
  });
});
