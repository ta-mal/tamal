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
import { OWNER, unique } from './r6-helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2350 (proposed, recommended default, blind loop r179): a drinks ticket on Barra says which
 * waiter rang it ("Mesa 2 · Beto") and its recall reads "Volver a barra" / "Mesa 2: vuelve a
 * barra.". Against the shared mock: the test has its own table and its own drink, and archives
 * the drink when it ends. The wording rules are pinned by `CocinaTicket.waiter.test.tsx`.
 */

const made: string[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDrink(page: Page, name: string): Promise<void> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const bar = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Barra',
  );
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const drinks = (
    (await categories.json()) as { items: { id: string; name: string }[] }
  ).items.find((c) => c.name === 'Bebidas');
  if (bar === undefined || drinks === undefined) throw new Error('The demo has no Barra.');
  const created = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: drinks.id, price: 4000, station_id: bar.id },
  });
  expect(created.ok()).toBe(true);
  made.push(((await created.json()) as { id: string }).id);
}

test.describe('Barra names the waiter and recalls to barra (TM-2350)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false } })
        .catch(() => undefined);
    }
  });

  for (const size of [
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    test(`at ${String(size.width)}x${String(size.height)} the card reads "· Beto" and the recall "Volver a barra"`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const label = await giveOwnTable(page);
      const drink = unique('Cerveza');
      await makeDrink(page, drink);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await floorDrawn(page);

      await tile(page, label).click();
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(drink);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(drink) }));
      await page.getByRole('button', { name: /^Enviar \(/ }).click();
      await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
      await leaveOrder(page);
      await floorDrawn(page);

      await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
      await expect(page.getByTestId('cocina')).toBeVisible();
      const chips = page.locator('.cocina-stations');
      await chips.getByRole('button', { name: /^Barra/ }).click();
      await expect(chips.getByRole('button', { name: /^Barra/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      const card = ticketOf(page, drink);
      await expect(card).toHaveCount(1);
      const waiter = card.getByTestId('cocina-waiter');
      await expect(waiter).toHaveText('· Beto');
      // The header keeps one row: the waiter sits on the table's line, not under it.
      const head = await card.locator('.cocina-head').boundingBox();
      const name = await waiter.boundingBox();
      expect(name?.y ?? 0).toBeLessThan((head?.y ?? 0) + 40);

      await card.getByRole('button', { name: /^Listo/ }).click();
      await expect(ticketOf(page, drink)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
        timeout: 15_000,
      });
      await page.getByTestId('cocina-listas-chip').click();
      const row = page.getByTestId('cocina-listas-row').filter({ hasText: drink });
      const recall = row.getByRole('button', { name: `Volver a barra: Mesa ${label}` });
      await expect(recall).toHaveText('Volver a barra');
      await recall.click();
      await expect(page.getByTestId('cocina-recalled')).toHaveText(
        `Mesa ${label}: vuelve a barra.`,
      );
    });
  }
});
