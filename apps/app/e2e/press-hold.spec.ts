import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * TM-1878: a dish whose save lands while a tap on "Dividir cuenta" is pressed no longer eats the
 * tap. The save draws the dish's line and the "added" notice, which takes a band above the lines,
 * so everything below moved down between the press and the release; the release fell on a line
 * and the sheet never opened (Firefox CI: split-chips, cuenta-activa, r8-toast). Now the order
 * holds still while a pointer is pressed and shows the dish once the tap is done.
 *
 * The press is a real mouse press held over the button; the dish is added during it with a click
 * that has no press of its own (`element.click()`, as Enter on the button would), and the test
 * waits for the save to land (the screen reader's "1 × ... en el pedido") before it lets go. The
 * mock is shared and never reset: the dishes have names no other run uses and the table is the
 * test's own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const search = (page: Page) => menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
const face = (page: Page, name: string) =>
  menu(page).getByRole('button', { name: new RegExp(name) });
/** The screen reader's "1 × <dish> en el pedido": said when the dish's save lands, never held. */
const saved = (page: Page, dish: string) =>
  page.locator('p.pos-sr[role="status"]', { hasText: `${dish} en el pedido` });
const notice = (page: Page) => page.getByTestId('added-toast').locator('.pos-toast');

test('a dish that lands while "Dividir cuenta" is pressed does not eat the tap (TM-1878)', async ({
  page,
}) => {
  const tacos = unique('Tacos');
  const jarra = unique('Jarra');
  const gringa = unique('Gringa');
  const label = await giveOwnTable(page);
  await makeDish(page, tacos, 9000);
  await makeDish(page, jarra, 14000);
  await makeDish(page, gringa, 8500);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();
  for (const name of [tacos, jarra]) {
    await search(page).fill(name);
    await tapDish(face(page, name));
  }
  // Settled: both lines saved, the last notice gone (its band given back).
  await expect(saved(page, jarra)).toHaveCount(1);
  await expect(notice(page)).toContainText(jarra);
  await expect(notice(page)).toHaveCount(0);
  await search(page).fill(gringa);
  await expect(face(page, gringa)).toBeVisible();

  const split = page.getByRole('button', { name: 'Dividir cuenta' });
  await expect(split).toBeVisible();
  const box = await split.boundingBox();
  if (box === null) throw new Error('"Dividir cuenta" has no box.');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await face(page, gringa).evaluate((node) => {
    (node as HTMLElement).click();
  });
  // The save landed: before TM-1878 its line and notice were drawn now, under the pointer. The
  // wait stays well inside the app's longest hold (`MAX_HOLD_MS`, 3 s), after which a finger left
  // down no longer holds the screen.
  await expect(saved(page, gringa)).toHaveCount(1, { timeout: 2_000 });
  await page.mouse.up();

  await expect(page.getByRole('dialog', { name: 'Dividir cuenta' })).toBeVisible();
  // Once the tap is done, the dish shows.
  await expect(
    page.getByRole('region', { name: 'Pedido', exact: true }).locator('.pos-tline', {
      hasText: gringa,
    }),
  ).toHaveCount(1);
});
