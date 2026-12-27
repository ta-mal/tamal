import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  lockTablet,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1813 (proposed, recommended default "espera-por-mesero"): a manager's strip of waiter chips on
 * Mesas. A tap on a chip shows only that waiter's tables, a second tap clears it; waiters get no
 * strip. A dish nobody sent says "sin enviar · N min" on its tile for everyone. One tablet keeps
 * its sales to itself; each test has its own two tables, so what other tests leave on the shared
 * mock changes only the counts on the chips, never the tiles looked at here. The amber past the
 * kitchen's mark is pinned by the unit tests on fixed clocks.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const strip = (page: Page) => page.getByRole('group', { name: 'Esperas por mesero' });

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
}

/** The signed-in person opens `label` and leaves one dish not sent. */
async function leaveUnsentDish(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await leaveOrder(page);
  await floorDrawn(page);
}

test('a manager filters the floor by waiter with a chip; waiters see no strip', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const anasTable = await giveOwnTable(page);
  const betosTable = await giveOwnTable(page);
  const dish = unique('Pozole');
  await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);

  // Ana holds one table with a dish nobody sent: its tile counts the wait, and she has no strip.
  await enter(page, 'Ana', '3333');
  await floorDrawn(page);
  await leaveUnsentDish(page, anasTable, dish);
  await expect(tile(page, anasTable).getByTestId('tile-unsent-wait')).toHaveText(
    /sin enviar · \d+ min/,
  );
  await expect(strip(page)).toHaveCount(0);
  await lockTablet(page);

  // Beto holds another one, and has no strip either.
  await enter(page, 'Beto', '2222');
  await floorDrawn(page);
  await leaveUnsentDish(page, betosTable, dish);
  await expect(strip(page)).toHaveCount(0);
  await lockTablet(page);

  // Marisol (manager) sees a chip per waiter, and one tap narrows the floor to that waiter.
  await enter(page, 'Marisol', '1111');
  await floorDrawn(page);
  await expect(strip(page)).toBeVisible();
  const ana = strip(page)
    .getByTestId('waiter-chip')
    .filter({ hasText: /^Ana · / });
  const beto = strip(page)
    .getByTestId('waiter-chip')
    .filter({ hasText: /^Beto · / });
  await expect(ana).toHaveCount(1);
  await expect(beto).toHaveCount(1);
  await expect(tile(page, anasTable)).toBeVisible();
  await expect(tile(page, betosTable)).toBeVisible();

  await ana.click();
  await expect(ana).toHaveAttribute('aria-pressed', 'true');
  await expect(tile(page, anasTable)).toBeVisible();
  await expect(tile(page, betosTable)).toHaveCount(0);

  // The same chip again clears the filter.
  await ana.click();
  await expect(ana).toHaveAttribute('aria-pressed', 'false');
  await expect(tile(page, anasTable)).toBeVisible();
  await expect(tile(page, betosTable)).toBeVisible();
});
