import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-1890 (waiter loop r65): "Abiertas" lists every open table as a row, the one open the longest
 * first, and a tap on a row opens the table. Three tables are opened one after the other, in an
 * order no table number or label gives; the list must follow the clock. The sales stay on this
 * tablet (`keepSalesOnTablet`), the tables are this test's own and its dish leaves the menu.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const dishIds: string[] = [];
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const modes = (page: Page) => page.getByRole('group', { name: 'Mostrar' });
const rows = (page: Page) =>
  page.getByRole('list', { name: 'Mesas abiertas, la más antigua primero' }).getByRole('button');

async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no categories.');
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000 },
  });
  expect(made.ok()).toBe(true);
  dishIds.push(((await made.json()) as { id: string }).id);
  return name;
}

/** Opens a table from "Todas", sells one dish on it and leaves it unsent, open. */
async function sell(page: Page, label: string, dish: string): Promise<void> {
  await modes(page).getByRole('button', { name: 'Todas' }).click();
  await tile(page, label).click();
  await orderOpened(page);
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$40.00');
  await leaveOrder(page);
  await expect(tile(page, label)).toContainText('$40.00');
}

/** The labels of this test's tables, in the order the list draws them. */
async function listed(list: Locator, mine: string[]): Promise<string[]> {
  const texts = await list.allTextContents();
  // A row's text runs together ("Mesa M4k2xAna35 min…"); the labels are unique.
  return texts
    .map((text) => mine.find((label) => text.includes(`Mesa ${label}`)))
    .filter((label): label is string => label !== undefined);
}

test.describe('Abiertas: the open tables, longest open first (TM-1890)', () => {
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('three tables opened at different times are listed oldest first, and a tap opens one', async ({
    page,
  }) => {
    const [a, b, c] = [
      await giveOwnTable(page),
      await giveOwnTable(page),
      await giveOwnTable(page),
    ];
    const dish = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await floorDrawn(page);

    // Opened in this order: b, then c, then a.
    for (const label of [b, c, a]) await sell(page, label, dish);

    let taps = 0;
    const tap = async (target: Locator) => {
      taps += 1;
      await target.click();
    };
    // From the floor, one tap shows the list.
    await tap(modes(page).getByRole('button', { name: 'Abiertas' }));
    await expect(modes(page).getByRole('button', { name: 'Abiertas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(rows(page).filter({ hasText: `Mesa ${a}` })).toHaveCount(1);
    expect(taps).toBe(1);
    expect(await listed(rows(page), [a, b, c])).toEqual([b, c, a]);
    // Each row says the table, who has it, how long it has been open and the total.
    const first = rows(page).filter({ hasText: `Mesa ${b}` });
    await expect(first).toContainText('Ana');
    await expect(first).toContainText(/\d+ min/);
    await expect(first).toContainText('$40.00');

    // One tap on a row opens that table's order.
    await tap(first);
    expect(taps).toBe(2);
    await orderOpened(page);
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await leaveOrder(page);

    // The view is kept when she comes back, and Mis mesas / Todas leave it.
    await expect(modes(page).getByRole('button', { name: 'Abiertas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await modes(page).getByRole('button', { name: 'Todas' }).click();
    await expect(rows(page)).toHaveCount(0);
    await expect(tile(page, a)).toBeVisible();
  });
});
