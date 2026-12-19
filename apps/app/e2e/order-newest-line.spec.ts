import { expect, type Locator, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * #1133: the ticket lines scroll inside their panel; after each tap on a dish the line it added
 * or changed is on screen, so the waiter sees the add without scrolling (design 5.2 and 8).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/**
 * The row shows in the box the lines scroll in: all of it, or all the box has room for when the
 * row is taller than the box (a short tablet leaves the lines about one row of room).
 */
async function isShown(page: Page, row: Locator): Promise<boolean> {
  const box = await page.locator('.pos-ticket-scroll').boundingBox();
  const at = await row.boundingBox();
  if (box === null || at === null) return false;
  const shown = Math.min(at.y + at.height, box.y + box.height) - Math.max(at.y, box.y);
  return shown >= Math.min(at.height, box.height) - 4;
}

test('the newest line of a long order is on screen after each tap', async ({ page }) => {
  // A short tablet: five dishes do not fit in the lines' box.
  await page.setViewportSize({ width: 1024, height: 768 });
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const stamp = unique('Plato').split(' ')[1] ?? 'x';
  const names = ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco', 'Seis'].map((n) => `${n}${stamp}`);
  for (const name of names) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 3500 },
    });
    expect(made.ok()).toBe(true);
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(stamp);

  for (const name of names) {
    await menu(page)
      .getByRole('button', { name: new RegExp(name) })
      .click();
    const row = page.locator('.pos-tline', { hasText: name });
    await expect(row).toHaveCount(1);
    await expect.poll(() => isShown(page, row)).toBe(true);
  }

  // One more of the first dish, whose line has scrolled out at the top: it comes back into view.
  const firstName = names[0] ?? '';
  const firstRow = page.locator('.pos-tline', { hasText: firstName });
  // The scroll left it above the box, so this proves the tap brings it back.
  expect(await isShown(page, firstRow)).toBe(false);
  await menu(page)
    .getByRole('button', { name: new RegExp(firstName) })
    .click();
  await expect(firstRow.locator('.pos-tline-qty')).toHaveText(/^2\b/);
  await expect.poll(() => isShown(page, firstRow)).toBe(true);
});
