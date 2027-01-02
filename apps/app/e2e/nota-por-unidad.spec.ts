import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2317 (proposed, recommended default, blind loop r165; replaces #1865's "¿A cuántos?" row):
 * on a dish of more than one unit ("orden de 3") a quick note is for all the units at once, in
 * the fewest taps; the notice after the add offers "Solo 2 · Solo 1" to narrow it, and the bill
 * line and the Cocina ticket say it. A tablet of its own with a table and dishes only this test
 * has; the dishes and the group are deleted after.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const made: string[] = [];
const groups: string[] = [];

async function makeDish(page: Page, name: string, withTortilla = false): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const groupIds: string[] = [];
  if (withTortilla) {
    const group = await page.request.post('/v1/menu/modifier-groups', {
      headers: OWNER,
      data: {
        name: unique('Tortilla'),
        min_select: 1,
        max_select: 1,
        options: [
          { name: 'Maíz', price_delta: 0 },
          { name: 'Harina', price_delta: 0 },
        ],
      },
    });
    expect(group.ok()).toBe(true);
    const id = ((await group.json()) as { id: string }).id;
    groups.push(id);
    groupIds.push(id);
  }
  const done = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 6500, modifier_group_ids: groupIds },
  });
  expect(done.ok()).toBe(true);
  made.push(((await done.json()) as { id: string }).id);
}

async function atTable(page: Page, dishes: { name: string; tortilla?: boolean }[]): Promise<void> {
  const label = await giveOwnTable(page);
  for (const dish of dishes) await makeDish(page, dish.name, dish.tortilla === true);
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

test.describe('a note on an orden de 3 (TM-2317)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
    for (const id of groups.splice(0)) {
      await request.delete(`/v1/menu/modifier-groups/${id}`, { headers: OWNER });
    }
  });

  test('Sin cebolla on an orden de 3 with a tortilla: 3 taps, for all 3, and Cocina says it', async ({
    page,
  }) => {
    const dish = unique('Tacos al pastor (orden de 3)');
    await atTable(page, [{ name: dish, tortilla: true }]);
    const sheet = await openNote(page, dish); // tap 1
    await sheet.getByRole('radio', { name: /Maíz/ }).click({ force: true }); // tap 2
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Sin cebolla', exact: true }).click(); // tap 3
    await expect(sheet).toBeHidden();
    const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
    await expect(ticket.locator('.pos-tline')).toHaveCount(1);
    await expect(ticket.locator('.pos-tline')).toContainText('Sin cebolla');
    await expect(ticket.locator('.pos-tline')).not.toContainText(/\d sin cebolla/);
    // The notice says it is for all 3 and offers to narrow it.
    const notice = page.getByTestId('added-toast');
    await expect(notice).toContainText('Sin cebolla en 3');
    await expect(notice.getByRole('button')).toHaveText(['Solo 2', 'Solo 1']);
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    const kitchen = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(kitchen).toHaveCount(1);
    await expect(kitchen).toContainText(/sin cebolla/i);
    await expect(kitchen).not.toContainText(/\d sin cebolla/i);
  });

  test('a chip tapped before the tortilla stays lit and is kept; "Solo 2" narrows it', async ({
    page,
  }) => {
    const dish = unique('Tacos de bistec (orden de 3)');
    await atTable(page, [{ name: dish, tortilla: true }]);
    const sheet = await openNote(page, dish);
    const chip = sheet.getByRole('button', { name: 'Sin cebolla', exact: true });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet).toBeVisible();
    await sheet.getByRole('radio', { name: /Harina/ }).click({ force: true });
    await expect(sheet).toBeHidden();
    const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
    await expect(ticket.locator('.pos-tline')).toContainText('Sin cebolla');
    await page
      .getByTestId('added-toast')
      .getByRole('button', { name: 'Solo 2', exact: true })
      .click();
    await expect(ticket.locator('.pos-tline')).toContainText('2 sin cebolla');
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    const kitchen = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(kitchen).toContainText(/2 sin cebolla/i);
  });

  test('a dish of one unit adds at the first tap, with no narrowing notice', async ({ page }) => {
    const single = unique('Gringa');
    await atTable(page, [{ name: single }]);
    const sheet = await openNote(page, single);
    await sheet.getByRole('button', { name: 'Sin cebolla', exact: true }).click();
    await expect(sheet).toBeHidden();
    const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
    await expect(ticket.locator('.pos-tline', { hasText: single })).toContainText('Sin cebolla');
    await expect(page.getByTestId('added-toast').getByRole('button')).toHaveCount(0);
  });
});
