import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-1830 (waiter loop r52): after a join the table that went into it is not "Libre". It reads
 * "Unida a Mesa 5" and opens Mesa 5's order; Mesa 5 reads "Mesa 5 + 6"; when the bill closes both
 * tables are plain again. Each test has tables and a dish of its own (the mock is shared).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Mesa / });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  return name;
}

async function sell(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(ticket(page).locator('.pos-tline')).not.toHaveCount(0);
}

test('a joined table reads "Unida a Mesa 5", opens that bill, and both are plain when it closes', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const [first, second] = [await giveOwnTable(page), await giveOwnTable(page)];
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await sell(page, first, dish);
  await leaveOrder(page);
  await sell(page, second, dish);
  // Mover o unir, Unir cuentas, Mesa 5, Unir (nothing was sent: no PIN)
  await page.getByRole('button', { name: 'Mover o unir' }).click();
  await sheet(page).getByRole('button', { name: 'Unir cuentas' }).click();
  await sheet(page)
    .getByRole('button', { name: new RegExp(`Mesa ${first}`) })
    .click();
  await sheet(page)
    .getByRole('button', { name: `Unir con Mesa ${first}` })
    .click();
  await expect(sheet(page)).toHaveCount(0);
  await leaveOrder(page);

  // The joined table is occupied and says where it went; the table that took it in says both.
  await expect(tile(page, second)).toContainText(`Unida a Mesa ${first}`);
  await expect(tile(page, second)).not.toContainText('Libre');
  await expect(tile(page, first)).toContainText(`Mesa ${first} + ${second}`);

  // One tap on it opens the bill of the table it went into, never an empty order.
  await tile(page, second).click();
  await expect(page.getByRole('heading', { name: `Mesa ${first}` })).toBeVisible();
  await expect(page.getByTestId('order-total')).toHaveText('$80.00');

  // Paying the bill closes it: both tables go back to what they are.
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Recibido').fill('100');
  await pay.getByRole('button', { name: 'Cobrar $80.00' }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(tile(page, first)).toContainText('Libre');
  await expect(tile(page, second)).toContainText('Libre');
  await expect(tile(page, first)).not.toContainText(`+ ${second}`);
});
