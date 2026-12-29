import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-2148 (proposed, recommended default, waiter loop r129): a station chip on Cocina shows its
 * pending tickets ("Barra 2", nothing at 0), and an empty station says "Hay 1 comanda en Barra."
 * with one tap to that station. The test makes its own two stations, so what the other tests
 * leave on Cocina and Barra changes nothing; the sale is kept on the tablet. The rules are pinned
 * by `stationCounts.test.ts`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const SIZES = [
  { name: 'phone 390x844', viewport: { width: 390, height: 844 } },
  { name: 'portrait tablet 768x1024', viewport: { width: 768, height: 1024 } },
];
const madeStations: string[] = [];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const chip = (page: Page, name: string, count?: number) =>
  page
    .locator('.cocina-stations')
    .getByRole('button', {
      name: count === undefined ? name : `${name} ${String(count)}`,
      exact: true,
    });

/** Two stations of the test's own, and a dish sent to the second. */
async function makeStationsAndDish(
  page: Page,
  quiet: string,
  busy: string,
  dish: string,
): Promise<void> {
  const listed = await page.request.get('/v1/stations', { headers: OWNER });
  const [first] = ((await listed.json()) as { items: { location_id: string }[] }).items;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined || category === undefined) throw new Error('The demo data is missing.');
  const ids: string[] = [];
  for (const name of [quiet, busy]) {
    const made = await page.request.post('/v1/stations', {
      headers: OWNER,
      data: { location_id: first.location_id, name, kind: 'bar' },
    });
    expect(made.ok()).toBe(true);
    const id = ((await made.json()) as { id: string }).id;
    madeStations.push(id);
    ids.push(id);
  }
  const item = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: dish, category_id: category.id, price: 3500, station_id: ids[1] },
  });
  expect(item.ok()).toBe(true);
}

test.describe('Cocina station chips carry their count (TM-2148)', () => {
  test.afterEach(async ({ page }) => {
    for (const id of madeStations.splice(0)) {
      await page.request
        .patch(`/v1/stations/${id}`, { headers: OWNER, data: { is_active: false }, timeout: 5_000 })
        .catch(() => undefined);
    }
  });

  for (const size of SIZES) {
    test(`${size.name}: the count on the other chip, the line on the empty one, one tap there`, async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width: 1280, height: 800 });
      const label = await giveOwnTable(page);
      const quiet = unique('Plancha');
      const busy = unique('Horno');
      const dish = unique('Pan');
      await makeStationsAndDish(page, quiet, busy, dish);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await page
        .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
        .click();
      await orderOpened(page);
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
      await page.getByRole('button', { name: /^Enviar \(/ }).click();
      await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
      await lockTablet(page);

      // The cook opens the empty station: the other chip says 1, its own says nothing.
      await page.setViewportSize(size.viewport);
      await enter(page, 'Chuy', '4444');
      await expect(page.getByTestId('cocina')).toBeVisible();
      await chip(page, quiet).click();
      await expect(chip(page, quiet)).toHaveAttribute('aria-pressed', 'true');
      await expect(chip(page, busy, 1)).toBeVisible();
      await expect(page.getByTestId('cocina-empty')).toBeVisible();
      const line = page.getByTestId('cocina-empty-other');
      await expect(line).toHaveText(`Hay 1 comanda en ${busy}.`);
      const box = await line.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(56);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(size.viewport.width);

      // One tap on the line opens that station, with its ticket.
      await line.click();
      await expect(chip(page, busy, 1)).toHaveAttribute('aria-pressed', 'true');
      const ticket = page.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(ticket).toHaveCount(1);

      // Live: "Listo" takes the number off the chip and the quiet chip stays plain.
      await ticket.getByRole('button', { name: /^Listo/ }).click();
      await expect(ticket).toHaveCount(0);
      await expect(chip(page, busy)).toBeVisible();
      await expect(chip(page, quiet)).toBeVisible();
      await expect(page.getByTestId('cocina-empty-other')).toHaveCount(0);
    });
  }
});
