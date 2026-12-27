import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  leaveOrder,
  lockTablet,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1718 "pasar-todas" (waiter loop r30), against the mock. At shift change the manager hands
 * every table of a waiter to another in 3 taps from Mesas (the table's "⋯", "Pasar todas sus mesas
 * a…", the name), where it took 6 a table. In the order, "Cambiar mesero" hands the table over at
 * the tap on the name (design 5.7). Leaving a table with another waiter's unsent dish does not ask
 * the manager to send it. Every test sells on tables of its own and keeps what it sells on its
 * own tablet: the mock is shared and never reset.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

// The dishes a test makes are archived when it ends, by the menu reporter (#1172).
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
  return name;
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const more = (page: Page, label: string) =>
  page.getByRole('button', { name: `Acciones de Mesa ${label}` });

function tapper() {
  let taps = 0;
  return {
    tap: async (target: Locator) => {
      taps += 1;
      await target.click();
    },
    count: () => taps,
  };
}

/** Ana sells a dish on each of three tables of the test's own and leaves it unsent. */
async function anaWithThreeTables(page: Page): Promise<[string, string, string]> {
  const labels = [await giveOwnTable(page), await giveOwnTable(page), await giveOwnTable(page)];
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  for (const label of labels) {
    await tile(page, label).click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await leaveOrder(page);
    await keptSalesSettled(page);
  }
  return labels as [string, string, string];
}

test.describe('Pasar todas sus mesas (#1718)', () => {
  test('the manager hands all of Ana’s tables to Beto in 3 taps; leaving one never asks her to send Ana’s dish', async ({
    page,
  }) => {
    const labels = await anaWithThreeTables(page);
    const [first, , third] = labels;
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await expect(tile(page, first)).toContainText('Ana');

    const { tap, count } = tapper();
    await tap(more(page, first));
    const sheet = page.getByRole('dialog', { name: `Mesa ${first}` });
    const row = sheet.getByRole('button', { name: /^Pasar todas sus mesas a…/ });
    // The row names Ana's first 3 tables, then "y N más". Other tests leave tables of Ana's open
    // on the shared mock, so this test's own may be among the "más" (#1738): it checks that the
    // row is Ana's and lists tables, and below that its own three all go to Beto.
    await expect(row).toContainText(/Ana: Mesa \S/);
    await tap(row);
    const names = page.getByRole('dialog', { name: 'Mesas de Ana' });
    await expect(names).toContainText('Toca el nombre de quien las atiende.');
    await tap(names.getByRole('button', { name: 'Beto', exact: true }));
    expect(count()).toBe(3);

    const toast = page.getByTestId('floor-toast');
    await expect(toast).toContainText(/\d+ mesas pasaron a Beto\./);
    await expect(names).toHaveCount(0);
    for (const label of labels) await expect(tile(page, label)).toContainText('Beto');

    // Ana's unsent dish stays unsent for Beto: the manager leaving the table is not asked.
    await expect(tile(page, third)).toContainText('1 sin enviar');
    await tile(page, third).click();
    await expect(page.getByRole('heading', { name: `Mesa ${third}` })).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await page.getByRole('button', { name: 'Volver a las mesas' }).first().click();
    await expect(tile(page, third)).toBeVisible();
    await expect(page.getByTestId('leave-unsent')).toHaveCount(0);
    await expect(tile(page, third)).toContainText('1 sin enviar');
    await expect(tile(page, third)).toContainText('Beto');
  });

  test('a manager leaving a table with only Ana’s unsent dish is not asked to send it', async ({
    page,
  }) => {
    const [first] = await anaWithThreeTables(page);
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await tile(page, first).click();
    await expect(page.getByRole('heading', { name: `Mesa ${first}` })).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await page.getByRole('button', { name: 'Volver a las mesas' }).first().click();
    await expect(tile(page, first)).toBeVisible();
    await expect(page.getByTestId('leave-unsent')).toHaveCount(0);
    await expect(tile(page, first)).toContainText('1 sin enviar');
  });

  test('Deshacer gives every table back to Ana', async ({ page }) => {
    const labels = await anaWithThreeTables(page);
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await more(page, labels[1]).click();
    await page
      .getByRole('dialog', { name: `Mesa ${labels[1]}` })
      .getByRole('button', { name: /^Pasar todas sus mesas a…/ })
      .click();
    await page
      .getByRole('dialog', { name: 'Mesas de Ana' })
      .getByRole('button', { name: 'Beto', exact: true })
      .click();
    const toast = page.getByTestId('floor-toast');
    await expect(toast).toContainText(/mesas pasaron a Beto\./);
    for (const label of labels) await expect(tile(page, label)).toContainText('Beto');
    await toast.getByRole('button', { name: 'Deshacer' }).click();
    await expect(toast).toContainText('Listo, quedó como estaba.');
    for (const label of labels) await expect(tile(page, label)).toContainText('Ana');
  });

  test('in the order, the tap on a name hands the table over: 3 taps, no "Pasar a"', async ({
    page,
  }) => {
    const labels = await anaWithThreeTables(page);
    const [first] = labels;
    await tile(page, first).click();
    await expect(page.getByRole('heading', { name: `Mesa ${first}` })).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    const { tap, count } = tapper();
    await tap(page.getByRole('button', { name: 'Mover o unir' }));
    const sheet = page.getByRole('dialog', { name: /^Mesa / });
    await tap(sheet.getByRole('button', { name: 'Cambiar mesero' }));
    await tap(sheet.getByRole('button', { name: 'Beto', exact: true }));
    expect(count()).toBe(3);
    await expect(sheet).toHaveCount(0);
    await page.getByRole('button', { name: 'Mover o unir' }).click();
    await sheet.getByRole('button', { name: 'Cambiar mesero' }).click();
    await expect(sheet).toContainText('Ahora la atiende Beto.');
  });
});
