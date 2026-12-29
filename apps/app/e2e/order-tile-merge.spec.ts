import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #2078: the same dish with the same required choice, rung twice from its tile, is one unsent
 * line of 2 (like the line's "+"); another choice is another line, and a sent line is never
 * joined. The mock is shared, so the dish and group here have names no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

async function start(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const group = await post(page, '/menu/modifier-groups', {
    name: unique('Tortilla'),
    min_select: 1,
    max_select: 1,
    options: [
      { name: 'Maíz', price_delta: 0 },
      { name: 'Harina', price_delta: 0 },
    ],
  });
  const dish = unique('Pastor');
  await post(page, '/menu/items', {
    name: dish,
    category_id: first.id,
    price: 6500,
    modifier_group_ids: [group.id],
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return dish;
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const unsent = (page: Page) => ticket(page).locator('.pos-tline:not(.is-sent)');

async function ring(page: Page, dish: string, tortilla: 'Maíz' | 'Harina'): Promise<void> {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  const sheet = page.getByRole('dialog', { name: dish });
  await sheet.getByLabel(new RegExp(`^${tortilla}`)).click();
  await expect(sheet).toBeHidden();
}

test('the same tile choice twice is one line of 2; another choice is its own line', async ({
  page,
}) => {
  const dish = await start(page);
  await ring(page, dish, 'Maíz');
  await expect(unsent(page)).toHaveCount(1);
  await ring(page, dish, 'Maíz');
  await expect(unsent(page)).toHaveCount(1);
  await expect(unsent(page).first()).toContainText('2 ×');
  await ring(page, dish, 'Harina');
  await expect(unsent(page)).toHaveCount(2);
  await ring(page, dish, 'Harina');
  await expect(unsent(page)).toHaveCount(2);
  await expect(unsent(page).nth(0)).toContainText('2 ×');
  await expect(unsent(page).nth(1)).toContainText('2 ×');
  await expect(unsent(page).nth(0)).toContainText('Maíz');
  await expect(unsent(page).nth(1)).toContainText('Harina');
});

test('Maíz, Harina, Maíz: the notice and Deshacer belong to the Maíz line', async ({ page }) => {
  const dish = await start(page);
  await ring(page, dish, 'Maíz');
  await ring(page, dish, 'Harina');
  await ring(page, dish, 'Maíz');
  await expect(unsent(page)).toHaveCount(2);
  await expect(unsent(page).nth(0)).toContainText('2 ×');
  await page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }).click();
  await expect(unsent(page)).toHaveCount(2);
  await expect(unsent(page).nth(0)).toContainText('Maíz');
  await expect(unsent(page).nth(0)).not.toContainText('2 ×');
  await expect(unsent(page).nth(1)).toContainText('Harina');
});

test('a sent line is never joined: the next tap is a new line', async ({ page }) => {
  const dish = await start(page);
  await ring(page, dish, 'Maíz');
  await ring(page, dish, 'Maíz');
  await expect(unsent(page)).toHaveCount(1);
  await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
  await expect(unsent(page)).toHaveCount(0);
  await ring(page, dish, 'Maíz');
  await expect(unsent(page)).toHaveCount(1);
  await expect(unsent(page).first()).not.toContainText('2 ×');
  await expect(ticket(page).locator('.pos-tline.is-sent').first()).toContainText('2 ×');
});
