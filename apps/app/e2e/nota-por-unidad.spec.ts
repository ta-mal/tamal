import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1865 (proposed, recommended default): on a dish of more than one unit ("orden de 3") a note
 * chip asks "¿A cuántos?" with all preselected; one more tap on 2 makes the note "2 sin cebolla",
 * and the bill line and the Cocina ticket say it. A dish of one unit is as before: the chip adds.
 * A tablet of its own with a table and dishes only this test has; the dishes are deleted after.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const made: string[] = [];

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const done = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 6500 },
  });
  expect(done.ok()).toBe(true);
  made.push(((await done.json()) as { id: string }).id);
}

async function atTable(page: Page, dishes: string[]): Promise<void> {
  const label = await giveOwnTable(page);
  for (const dish of dishes) await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
}

async function openNote(page: Page, dish: string) {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  const tile = menu(page).locator('.pos-tile', { has: page.locator('b', { hasText: dish }) });
  await tile.getByRole('button', { name: 'Nota' }).click();
  return page.getByRole('dialog', { name: dish });
}

test.describe('a note for some of the units (#1865)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('an orden de 3: Sin cebolla, then 2, reaches the bill and Cocina as "2 sin cebolla"', async ({
    page,
  }) => {
    const dish = unique('Tacos al pastor (orden de 3)');
    await atTable(page, [dish]);
    const sheet = await openNote(page, dish);
    await sheet.getByRole('button', { name: 'Sin cebolla', exact: true }).click(); // tap 1
    // Nothing was added yet: the row asks how many, all preselected.
    const row = sheet.getByRole('group', { name: '¿A cuántos?' });
    await expect(row.getByRole('button')).toHaveText(['1', '2', '3 (todos)']);
    await expect(row.getByRole('button', { name: '3 (todos)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await row.getByRole('button', { name: '2', exact: true }).click(); // tap 2
    await expect(sheet).toBeHidden();
    const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
    await expect(ticket.locator('.pos-tline')).toHaveCount(1);
    await expect(ticket.locator('.pos-tline')).toContainText('2 sin cebolla');
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    const kitchen = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(kitchen).toHaveCount(1);
    await expect(kitchen).toContainText(/2 sin cebolla/i);
  });

  test('"todos" keeps the plain note; a dish of one unit adds at the first tap', async ({
    page,
  }) => {
    const orden = unique('Quesadillas (orden de 3)');
    const single = unique('Gringa');
    await atTable(page, [orden, single]);
    const ticket = page.getByRole('region', { name: 'Pedido', exact: true });

    let sheet = await openNote(page, orden);
    await sheet.getByRole('button', { name: 'Sin salsa', exact: true }).click();
    await sheet.getByRole('button', { name: '3 (todos)' }).click();
    await expect(sheet).toBeHidden();
    await expect(ticket.locator('.pos-tline', { hasText: orden })).toContainText('Sin salsa');

    sheet = await openNote(page, single);
    await sheet.getByRole('button', { name: 'Sin cebolla', exact: true }).click();
    // One unit: no question, the chip adds the dish as before.
    await expect(sheet).toBeHidden();
    await expect(ticket.locator('.pos-tline', { hasText: single })).toContainText('Sin cebolla');
  });
});
