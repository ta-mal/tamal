import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1658 (proposed, recommended default, waiter loop r20): a ticket marked "Listo" by mistake comes
 * back after its "Deshacer" is gone, in 2 taps: "Listas", then "Volver a cocina". The table's tile
 * then drops "Lista para servir". Against the shared mock: the test has its own table and keeps
 * its sales on the tablet, and archives the dish it made when it ends. The rules are pinned on
 * fixed clocks by `kitchenListas.test.ts` and `kitchenWait.recall.test.ts`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const readyChip = (page: Page, label: string) =>
  page.getByRole('button', { name: `Mesa ${label}, Lista para servir. Toca cuando la sirvas.` });
const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-listas-chip')).toBeVisible();
}

async function openMesas(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);
}

test.describe('Cocina "Listas" and "Volver a cocina" (#1658)', () => {
  test.afterEach(async ({ page }) => {
    for (const id of made.splice(0)) {
      await page.request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('a ticket marked Listo by mistake comes back in 2 taps and the tile drops "Lista"', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const dish = unique('Pozole');
    await makeDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    // Send the dish from the table, back on Mesas.
    await tile(page, label).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    // The slip of the thumb: "Listo", and its "Deshacer" runs out (the "Listo" is saved).
    await openCocina(page);
    await expect(ticketOf(page, dish)).toHaveCount(1);
    await ticketOf(page, dish)
      .getByRole('button', { name: /^Listo/ })
      .click();
    await expect(ticketOf(page, dish)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });
    await openMesas(page);
    await expect(readyChip(page, label)).toBeVisible();

    // Tap 1: "Listas" shows the ticket, greyed, with when it was marked.
    await openCocina(page);
    await expect(ticketOf(page, dish)).toHaveCount(0);
    await page.getByTestId('cocina-listas-chip').click();
    const row = page.getByTestId('cocina-listas-row').filter({ hasText: dish });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(`Mesa ${label}`);
    await expect(row).toContainText(/lista (ahora|hace \d+ min)/);
    const recall = row.getByRole('button', { name: `Volver a cocina: Mesa ${label}` });
    await expect(recall).toBeEnabled();
    const box = await recall.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(56);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1024);

    // Tap 2: "Volver a cocina": the ticket is back among the pending ones, Listas closes.
    await recall.click();
    await expect(page.getByTestId('cocina-recalled')).toHaveText(`Mesa ${label}: vuelve a cocina.`);
    await expect(page.getByTestId('cocina-listas')).toHaveCount(0);
    await expect(ticketOf(page, dish)).toHaveCount(1);
    await expect(ticketOf(page, dish).getByRole('button', { name: /^Listo/ })).toBeVisible();

    // The floor no longer promises the food.
    await openMesas(page);
    await expect(tile(page, label)).toBeVisible();
    await expect(readyChip(page, label)).toHaveCount(0);

    // Still back after a reload: the recall is saved on the tablet.
    await page.reload();
    await enter(page, 'Beto', '2222');
    await openCocina(page);
    await expect(ticketOf(page, dish)).toHaveCount(1);
  });
});
