import { expect, type Page, test } from './base';
import {
  enter,
  firstDishSaved,
  giveOwnTable,
  keepSalesOnTablet,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2156 (proposed, recommended default (waiter loop r132)): a table note saved after Enviar shows
 * on the open Cocina ticket as "Nota nueva" until the cook taps it, and the station's chip carries
 * a dot meanwhile. Its own table and dish on the shared mock; the dish is taken off after, and the
 * sales stay on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page): Promise<{ id: string; name: string }> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('No Cocina in the demo.');
  const name = unique('Sopa');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 5500, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name };
}

async function removeDish(page: Page, id: string): Promise<void> {
  await page.request
    .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false }, timeout: 5_000 })
    .catch(() => undefined);
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tile = (page: Page, table: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
  });

test.describe('"Nota nueva" on Cocina (TM-2156)', () => {
  test.setTimeout(120_000);

  test('a note saved after Enviar marks the Cocina ticket until the cook taps it', async ({
    page,
  }) => {
    const table = await giveOwnTable(page);
    const dish = await makeDish(page);
    try {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await tile(page, table).click();
      await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();

      // Send the dish with no note.
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
      await expect(ticket(page).locator('.pos-tline-main', { hasText: dish.name })).toBeVisible();
      await firstDishSaved(page);
      await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
      await expect(ticket(page).getByText(/^Enviado /u)).toBeVisible();

      // The guest says something after: the note sheet no longer promises a printed comanda.
      await page.getByTestId('table-note-chip').click();
      const sheet = page.getByRole('dialog', { name: 'Nota de la mesa' });
      await expect(sheet).toContainText('La cocina la verá marcada como nueva en su pantalla.');
      await sheet.getByRole('button', { name: 'Prisa' }).click();
      await expect(sheet).toBeHidden();

      // Cocina: the open ticket carries the note tagged "Nota nueva", and the chip a dot.
      await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
      await expect(page.getByTestId('cocina')).toBeVisible();
      const cocina = page.getByTestId('cocina-ticket').filter({ hasText: dish.name });
      await expect(cocina.getByTestId('cocina-note-new')).toHaveText('Nota nueva');
      await expect(cocina.getByTestId('cocina-table-note')).toContainText('Nota de mesa: Prisa');
      const dot = page.getByTestId('cocina').getByTestId('cocina-station-dot');
      await expect(dot).toHaveCount(1);

      // It stays until the cook taps it; then the note reads as before and the dot is gone.
      await cocina.getByTestId('cocina-table-note').click();
      await expect(cocina.getByTestId('cocina-note-new')).toHaveCount(0);
      await expect(cocina.getByTestId('cocina-table-note')).toContainText('Nota de mesa: Prisa');
      await expect(dot).toHaveCount(0);
    } finally {
      await removeDish(page, dish.id);
    }
  });
});
