import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-1907: a Venta rápida paid first gives the guest a number: "Pedido C-6" big on Cobrado, and the
 * same heading on the Cocina ticket, so four sales paid first are four different tickets.
 * Against the shared mock: each test has its own dish names and its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDrink(page: Page): Promise<string> {
  const name = unique('Cerveza');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4500 },
  });
  expect(made.ok()).toBe(true);
  return name;
}

/** One Venta rápida of `dish`, paid by card first. Returns the number Cobrado showed. */
async function sellFirst(page: Page, dish: string): Promise<string> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$45.00');
  await ticket(page)
    .getByRole('button', { name: /^Cobrar/ })
    .click();
  await expect(pay(page)).toBeVisible();
  await pay(page).getByRole('radio', { name: 'Tarjeta' }).click();
  await pay(page).getByRole('button', { name: 'Cobrar $45.00' }).click();
  const done = page.getByRole('dialog', { name: 'Cobrado' });
  const shown = done.getByTestId('pickup-number');
  await expect(shown).toBeVisible();
  await expect(shown).toContainText('Dile este número al cliente.');
  const heading = (await shown.locator('strong').textContent()) ?? '';
  expect(heading).toMatch(/^Pedido [A-Z0-9]+-\d+$/);
  await done.getByRole('button', { name: 'Listo' }).click();
  await expect(done).toHaveCount(0);
  return heading;
}

test('four quick sales paid first show four different numbers on Cobrado and in Cocina (TM-1907)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const dishes = [await makeDrink(page), await makeDrink(page), await makeDrink(page)];
  dishes.push(await makeDrink(page));
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');

  const numbers: string[] = [];
  for (const dish of dishes) numbers.push(await sellFirst(page, dish));
  expect(new Set(numbers).size).toBe(4);

  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  for (const [index, dish] of dishes.entries()) {
    const card = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(card).toHaveCount(1);
    await expect(card.locator('.cocina-title')).toHaveText(numbers[index] ?? '');
  }
});
