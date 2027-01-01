import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';

/**
 * TM-2197 (proposed, recommended default, waiter loop r141): the join names the pair and says it
 * cannot be undone before "Unir", and a toast says it again after. Tables of its own (`giveOwnTable`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

async function makeDish(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
  const name = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const sheet = (page: Page) => page.getByRole('dialog', { name: /^Mesa / });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function sell(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
}

async function openJoin(page: Page, other: string): Promise<void> {
  await page.getByRole('button', { name: 'Mover o unir' }).click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Unir cuentas' }).click();
  await sheet(page)
    .getByRole('button', { name: new RegExp(`Mesa ${other}`) })
    .click();
}

test('the join names the pair, Cancelar keeps both bills, Unir shows the toast', async ({
  page,
}) => {
  const first = await giveOwnTable(page);
  const second = await giveOwnTable(page);
  const dish = await makeDish(page);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await sell(page, first, dish);
  await leaveOrder(page);
  await sell(page, second, dish);

  const ask = `¿Unir Mesa ${second} con Mesa ${first}? No se puede deshacer.`;
  await openJoin(page, first);
  await expect(sheet(page).getByTestId('merge-ask')).toHaveText(ask);

  // Cancelar: the sheet goes away and both bills are as they were.
  await sheet(page).getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `Mesa ${second}` })).toBeVisible();
  await expect(page.getByTestId('order-total')).toHaveText('$40.00');
  await expect(page.getByTestId('joined-toast')).toHaveText('');
  await leaveOrder(page);
  await expect(tile(page, first)).not.toContainText('Unida');
  await expect(tile(page, second)).not.toContainText('Unida');
  await expect(tile(page, second)).not.toContainText('Libre');

  // Unir: the bills join and the toast says it is final.
  await tile(page, second).click();
  await expect(page.getByRole('heading', { name: `Mesa ${second}` })).toBeVisible();
  await openJoin(page, first);
  await expect(sheet(page).getByTestId('merge-ask')).toHaveText(ask);
  // The button reads "Unir"; its name for a screen reader keeps the table.
  const unir = sheet(page).getByRole('button', { name: `Unir con Mesa ${first}` });
  await expect(unir).toHaveText('Unir');
  await unir.click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId('joined-toast')).toHaveText(
    `Mesa ${second} pasó a Mesa ${first}. Unir no se puede deshacer.`,
  );
  await expect(page.getByTestId('order-total')).toHaveText('$80.00');
});
