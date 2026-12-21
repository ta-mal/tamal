import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * #1329 (round 8): a dish tapped plain, then "+ Extras" on the same card with its "Deshacer"
 * notice still up, put the extra on THAT line. It made a second line ("Alambre de res $145.00"
 * and "Alambre de res + Queso $160.00"): a check $145 too high. Own dish and group names.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

test('a dish, then + Extras on its card: one line with the extra, not two', async ({ page }) => {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const extras = await post(page, '/menu/modifier-groups', {
    name: unique('Extras'),
    min_select: 0,
    max_select: 3,
    options: [{ name: 'Queso', price_delta: 1500 }],
  });
  const name = unique('Alambre');
  await post(page, '/menu/items', {
    name,
    category_id: first.id,
    price: 14500,
    modifier_group_ids: [extras.id],
  });
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu(page)
    .getByRole('button', { name: new RegExp(name) })
    .click();
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  const tile = page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: name }) });
  await tile.getByRole('button', { name: '+ Extras' }).click();
  const sheet = page.getByRole('dialog', { name });
  await sheet.getByLabel(/^Queso/).click();
  await expect(sheet).toBeHidden();
  // One line, with the extra, at the price of the two together.
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  await expect(ticket(page)).toContainText('Queso');
  await expect(page.getByTestId('order-total')).toHaveText('$160.00');
});
