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
 * #1924 (waiter loop r76, proposed, recommended default "comanda-grande"): a Cocina ticket with
 * 8 dishes fits a 1024x768 tablet whole: it takes two columns, its dishes read at 26 px or more,
 * and "Listo" is on screen. Same dishes are one row with a count. Against the shared mock: the
 * test has its own table, keeps its sales on the tablet and archives the dishes it made. The
 * grouping rules are pinned by `cocinaGroups.test.ts`.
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

test.describe('Cocina: a big ticket fits the screen (#1924)', () => {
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

  test('8 dishes: two columns, 26 px or more, every dish and Listo on screen at 1024x768, a repeated dish is one row', async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const names = Array.from({ length: 7 }, (_, i) => unique(`Platillo${i}`));
    for (const dish of names) await makeDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
      })
      .click();
    const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
    // The first dish twice (one row "2 ...", 8 plates in all), the others once.
    for (const dish of [names[0], ...names]) {
      if (dish === undefined) continue;
      await search.fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    }
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const ticket = page.getByTestId('cocina-ticket').filter({ hasText: names[0] ?? '' });
    await expect(ticket).toHaveCount(1);
    // The repeated dish is one row with its count; the other six are one row each.
    await expect(ticket.getByTestId('cocina-line')).toHaveCount(7);
    await expect(ticket.getByTestId('cocina-line').first()).toContainText(`2 × ${names[0] ?? ''}`);

    // The settled screen: scrolled to the ticket, one frame later nothing moves.
    await ticket.scrollIntoViewIfNeeded();
    const listo = ticket.getByRole('button', { name: /^Listo/ });
    await expect(listo).toBeVisible();
    const view = page.viewportSize();
    const height = view?.height ?? 768;
    const box = await ticket.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(450); // two columns, not one narrow strip
    expect(box?.height ?? 9999).toBeLessThan(height - 120); // the whole ticket fits the screen
    const ready = await listo.boundingBox();
    expect((ready?.y ?? 9999) + (ready?.height ?? 0)).toBeLessThanOrEqual(height);
    for (const line of await ticket.getByTestId('cocina-line').all()) {
      const spot = await line.boundingBox();
      expect((spot?.y ?? 9999) + (spot?.height ?? 0)).toBeLessThanOrEqual(height);
    }
    const dishSize = await ticket
      .locator('.cocina-dish')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(dishSize).toBeGreaterThanOrEqual(26);

    // A dish row still taps done as one: "2 ..." marks both plates.
    const first = ticket.getByTestId('cocina-line').first();
    await first.getByRole('button', { name: new RegExp(`^Hecho: 2 ${names[0] ?? ''}`) }).click();
    await expect(first).toHaveAttribute('data-done', 'true');
  });
});
