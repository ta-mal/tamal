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
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #2004 (waiter loop r102, proposed, recommended default "cocina-agrupa"): a table of 12 rung by
 * seat (seat 12 first, then 1 to 8, three kids "Sin cebolla" on 9 to 11) reaches Cocina as two
 * rows, "9 × <dish>" and "3 × <dish>" with the note, their seats as buttons under them, and the
 * whole ticket with its Listo fits a 1024x768 tablet. Seats are a setting of the shared location:
 * the test holds the location lock only while it rings the round, then puts it back. Its table,
 * its dish and its tablet are its own; the dish leaves the menu at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const order = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const strip = (page: Page) => page.getByRole('group', { name: 'Asiento', exact: true });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setSeats(page: Page, url: string, on: boolean): Promise<void> {
  const done = await page.request.patch(url, { headers: OWNER, data: { seats_enabled: on } });
  expect(done.ok()).toBe(true);
}

/** A dish of the kitchen station no other run uses. */
async function makeDish(page: Page): Promise<string> {
  const name = `Gringa ${Math.random().toString(36).slice(2, 7)}`;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 6500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

test.describe('Cocina groups a big table by dish (#2004)', () => {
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

  test('a 12-seat round shows "9 × Gringa" and "3 × Gringa" with "sin cebolla", seats under each, Listo on screen at 1024x768', async ({
    page,
  }) => {
    test.setTimeout(240_000); // the other runs may hold the location first
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const dish = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    const lines = order(page).locator('.pos-tline');
    const tile = menu(page).locator('.pos-tile', {
      has: page.locator('.pos-item', { hasText: dish }),
    });
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setSeats(page, url, true);
      try {
        await page
          .locator('.pos-table', {
            has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
          })
          .click();
        await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
        await expect(tile).toBeVisible();
        // "Otro asiento" up to seat 12, rung first by mistake, as in r102.
        for (let seat = 5; seat <= 12; seat += 1) {
          await strip(page).getByRole('button', { name: 'Otro asiento' }).click();
          await expect(
            strip(page).getByRole('button', { name: `Asiento ${String(seat)}`, exact: true }),
          ).toBeVisible();
        }
        await tapDish(tile.getByRole('button', { name: new RegExp(dish) }).first());
        await expect(lines).toHaveCount(1);
        for (let seat = 1; seat <= 11; seat += 1) {
          await strip(page)
            .getByRole('button', { name: `Asiento ${String(seat)}`, exact: true })
            .click();
          if (seat <= 8) {
            await tapDish(tile.getByRole('button', { name: new RegExp(dish) }).first());
          } else {
            await tile.getByRole('button', { name: 'Nota' }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Sin cebolla' }).click();
            await expect(page.getByRole('dialog')).toHaveCount(0);
          }
          await expect(lines).toHaveCount(seat + 1);
        }
        await page.getByRole('button', { name: /^Enviar \(/ }).click();
        await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
      } finally {
        await setSeats(page, url, false);
      }
    });
    await leaveOrder(page);
    await floorDrawn(page);

    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const ticket = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(ticket).toHaveCount(1);
    const rows = ticket.getByTestId('cocina-line');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText(`9 × ${dish}`);
    await expect(rows.nth(1)).toContainText(`3 × ${dish}`);
    await expect(rows.nth(1)).toContainText(/sin cebolla/i);
    await expect(rows.nth(0)).not.toContainText(/sin cebolla/i);
    const seatsOf = (n: number) => rows.nth(n).getByTestId('cocina-seat');
    await expect(seatsOf(0)).toHaveText(['1', '2', '3', '4', '5', '6', '7', '8', '12']);
    await expect(seatsOf(1)).toHaveText(['9', '10', '11']);

    // The settled screen: scrolled to the ticket, the whole ticket and its Listo fit.
    await ticket.scrollIntoViewIfNeeded();
    const listo = ticket.getByRole('button', { name: /^Listo/ });
    await expect(listo).toBeVisible();
    const box = await ticket.boundingBox();
    expect(box?.height ?? 9999).toBeLessThan(768 - 120);
    const ready = await listo.boundingBox();
    expect((ready?.y ?? 9999) + (ready?.height ?? 0)).toBeLessThanOrEqual(768);

    // One seat marks its plate alone: the row stays one, Listo now counts what is left.
    await seatsOf(1).filter({ hasText: /^10$/ }).click();
    await expect(seatsOf(1).filter({ hasText: /10$/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(2);
    await expect(listo).toHaveText('Listo lo que falta (11)');

    // The kids' row then marks only the plates left (9 and 11): 10 stays done, not taken back.
    await rows
      .nth(1)
      .getByRole('button', { name: new RegExp(`^Hecho: 2 ${dish}, Mesa`) })
      .click();
    await expect(rows.nth(1)).toHaveAttribute('data-done', 'true');
    await expect(seatsOf(1).filter({ hasText: /10$/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(listo).toHaveText('Listo lo que falta (9)');

    // The last row left is the ticket's Listo: the ticket goes to Listas.
    await rows
      .nth(0)
      .getByRole('button', { name: new RegExp(`^Hecho: 9 ${dish}, Mesa`) })
      .click();
    await expect(page.getByText(`Mesa ${label} lista`)).toBeVisible();
    await expect(ticket).toHaveCount(0);
  });
});
