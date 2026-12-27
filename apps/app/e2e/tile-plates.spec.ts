import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1726 (proposed, recommended default "contar-platos"): "3 × Taco" is one line of 3 plates. The
 * floor tile says "3 sin enviar" and, held, "3 en espera": the same 3 the Enviar button counts.
 * Its own dish and table on the shared mock; what it sells stays on its tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeSetup(page: Page): Promise<{ table: string; taco: string; bistec: string }> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('No Cocina in the demo.');
  const setup = { table: await giveOwnTable(page), taco: unique('Taco'), bistec: unique('Bistec') };
  for (const [name, price] of [
    [setup.taco, 2500],
    [setup.bistec, 9500],
  ] as const) {
    const answer = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: category.id, price, station_id: kitchen.id },
    });
    expect(answer.ok()).toBe(true);
  }
  return setup;
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const floor = (page: Page) => page.getByRole('region', { name: 'Mesas', exact: true });
const tile = (page: Page, table: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
  });

test('3 × Taco reads 3 on the tile and on the button, unsent and held (#1726)', async ({
  page,
}) => {
  const setup = await makeSetup(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await tile(page, setup.table).click();
  await expect(page.getByRole('heading', { name: `Mesa ${setup.table}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  // The taco goes last: its row is the one that shows "Agregar uno".
  for (const name of [setup.bistec, setup.taco]) {
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
    await expect(ticket(page).locator('.pos-tline-main', { hasText: name })).toBeVisible();
  }
  const more = ticket(page).getByRole('button', { name: `Agregar uno de ${setup.taco}` });
  await more.click();
  await more.click();
  await expect(ticket(page).getByRole('button', { name: 'Enviar (4)' })).toBeEnabled();

  // Unsent: the tile says 3, like the button.
  await page.getByRole('button', { name: 'Volver a las mesas' }).click();
  await page.getByTestId('leave-unsent').getByRole('button', { name: 'Dejar sin enviar' }).click();
  await expect(floor(page)).toBeVisible();
  await expect(tile(page, setup.table).locator('.pos-unsent')).toHaveText('4 sin enviar');

  // Held: the button and the tile both say 3.
  await tile(page, setup.table).click();
  const box = ticket(page).getByRole('checkbox', { name: `Enviar ${setup.taco}` });
  await expect(box).toBeVisible();
  await box.click();
  await expect(box).toHaveAttribute('aria-checked', 'false');
  await expect(
    ticket(page).getByRole('button', { name: /Enviar \(1\) · 3 en espera/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Volver a las mesas' }).click();
  await page.getByTestId('leave-unsent').getByRole('button', { name: 'Dejar sin enviar' }).click();
  await expect(floor(page)).toBeVisible();
  await expect(tile(page, setup.table).getByTestId('tile-waiting')).toHaveText('3 en espera');
  await expect(tile(page, setup.table).locator('.pos-unsent')).toHaveText('1 sin enviar');
});
