import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * #2001 (proposed, recommended default "unir-con-descuento"): Mesa A has 10 % off the whole bill,
 * given with Marisol's PIN. Ana, a waiter who may not discount, joins Mesa B into it: the 10 %
 * would cover Mesa B's dish too, so the join sheet shows Marisol's PIN pad in place of "Unir",
 * with "Toda la cuenta: 10 %" in what she signs; the last digit joins and the total is 10 % off
 * both dishes. Against the mock API, on tables and a dish of this test's own (the dish is taken
 * off the menu when the test ends); the sales stay on the tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const dishIds: string[] = [];
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Mesa / });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4000 },
  });
  expect(made.ok()).toBe(true);
  dishIds.push(((await made.json()) as { id: string }).id);
  return name;
}

async function sell(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$40.00');
}

test.describe('a join into a bill discounted as a whole (#2001)', () => {
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('a waiter joins only with a manager PIN, and the discount covers both dishes', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    const [kept, joined] = [await giveOwnTable(page), await giveOwnTable(page)];
    const dish = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');

    // Mesa A: 10 % off the whole bill, which Ana may give only with Marisol's PIN.
    await sell(page, kept, dish);
    await ticket(page).getByRole('button', { name: 'Descuento a la cuenta' }).click();
    const discount = page.getByRole('dialog', { name: 'Descuento a la cuenta' });
    await discount.getByRole('button', { name: '10 %' }).click();
    await discount.getByRole('radio', { name: 'Promoción' }).click();
    await discount.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(discount).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$36.00');
    await leaveOrder(page);

    // Mesa B joins into it: the join asks for Marisol's PIN, naming the discount she signs.
    await sell(page, joined, dish);
    await page.getByRole('button', { name: 'Mover o unir' }).click();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Unir cuentas' }).click();
    // Other tests' open bills may be listed (the mock is shared): pick Mesa A. A tap on the bill
    // already picked keeps it picked.
    const chip = sheet(page).locator('[data-order-id]', { hasText: kept });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet(page)).toContainText(
      'también se aplicará a los platillos que pasan: un gerente debe autorizarlo con su PIN.',
    );
    await expect(sheet(page).getByTestId('merge-signs')).toContainText('Toda la cuenta: 10 %');
    await expect(sheet(page).getByRole('button', { name: `Unir con Mesa ${kept}` })).toHaveCount(0);
    const marisol = sheet(page).getByRole('button', { name: 'Marisol' });
    if (await marisol.isVisible()) await marisol.click();
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${kept}` })).toBeVisible();
    // 10 % off both dishes: $80.00 − $8.00.
    await expect(page.getByTestId('order-total')).toHaveText('$72.00');
  });
});
