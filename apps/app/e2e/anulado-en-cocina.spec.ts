import { expect, type Page, test } from './base';
import {
  backToTable,
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-1960 (proposed, recommended default, waiter loop r84): a sent dish voided afterwards shows
 * on Cocina struck, "NO PREPARAR", and its button reads "Quitar", not "Listo". Tapping it says
 * "anulada, no se prepara" (never "lista"), the ticket leaves Cocina, Listas keeps it as
 * "anulada" with nothing to take back, and the table's tile never says "Lista para servir".
 * Against the shared mock: the test has its own table, dish and tablet, and archives the dish.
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
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });
const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

test.describe('a voided dish on Cocina (TM-1960)', () => {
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

  test('a ticket of one voided dish says Quitar, tells no "lista" and sits in Listas as anulada', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const dish = unique('Gringa');
    await makeDish(page, dish);
    // A printer is plugged, so "Enviar" ends in the sent toast and not in notices to hand over.
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () => Promise.resolve({ ok: true }),
      };
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);

    // Ana sends the dish and voids it with a manager's PIN.
    await enter(page, 'Ana', '3333');
    await floorDrawn(page);
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${label}$`) }),
      })
      .click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    await ticket(page)
      .getByRole('button', { name: `Anular ${dish}` })
      .click();
    await sheet(page).getByRole('radio', { name: 'Se capturó mal' }).click();
    await sheet(page).getByRole('radio', { name: 'No, no se preparó' }).click();
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);

    // Beto's Cocina: struck, NO PREPARAR, and "Quitar" where "Listo" was.
    await lockTablet(page);
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const card = ticketOf(page, dish);
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('NO PREPARAR');
    await expect(card.getByRole('button', { name: /^Listo/ })).toHaveCount(0);
    const quitar = card.getByRole('button', { name: `Quitar anulada: Mesa ${label}` });
    await expect(quitar).toHaveText('Quitar');
    await quitar.click();
    await expect(card).toHaveCount(0);

    // The notice says anulada, never "lista".
    const notice = page.locator('.cocina-undo');
    await expect(notice).toContainText(`Mesa ${label}: anulada, no se prepara.`);
    await expect(notice).not.toContainText(/ lista/);
    await expect(notice).toHaveCount(0, { timeout: 15_000 });

    // Listas keeps it as anulada, with nothing to take back.
    await page.getByTestId('cocina-listas-chip').click();
    const row = page.getByTestId('cocina-listas-row').filter({ hasText: dish });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('anulada');
    await expect(row).not.toContainText(/lista (ahora|hace)/);
    await expect(row.getByRole('button', { name: /^Volver a cocina/ })).toHaveCount(0);

    // The floor never promises the food.
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(page);
    await expect(
      page.getByRole('button', {
        name: `Mesa ${label}, Lista para servir. Toca cuando la sirvas.`,
      }),
    ).toHaveCount(0);
  });
});
