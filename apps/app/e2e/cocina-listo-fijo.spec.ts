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
 * TM-2122 (waiter loop r121): on Cocina each "Listo" showed its "Deshacer" pill in the page flow,
 * so every tap pushed the tickets down and the pill's end pulled them back up: the next "Listo"
 * moved under the cook's thumb and some taps cleared nothing. The pill is now one overlay above
 * the bottom of the screen (08-pos-design.md section 9: one at a time, a new one replaces it).
 * The test has its own dish and table; the sale stays on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const TICKETS = 8;
const TAPS = 5;

const SIZES = [
  { name: '390x844', width: 390, height: 844 },
  { name: '1024x768', width: 1024, height: 768 },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const listoButtons = (page: Page) => page.locator('button', { hasText: /^Listo$/ });

/**
 * A dish of the test's own at Cocina: its id. (The mock's snapshot has the demo's two stations
 * only, so the test's own table and dish are what keep its tickets apart; its sales stay on
 * the tablet.)
 */
async function makeDish(page: Page, dish: string): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: dish, category_id: category.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

test.describe('Cocina: "Listo" stays under the thumb (TM-2122)', () => {
  const made: string[] = [];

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

  for (const size of SIZES) {
    test(`${size.name}: ${TAPS} taps at one spot clear ${TAPS} of ${TICKETS} tickets and nothing moves`, async ({
      page,
    }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: 1280, height: 800 });
      const label = await giveOwnTable(page);
      const dish = unique('Gringa');
      made.push(await makeDish(page, dish));
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await page
        .locator('.pos-table', {
          has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
        })
        .click();
      await orderOpened(page);
      // One sent round is one ticket: eight rounds of one dish at the one table.
      for (let round = 1; round <= TICKETS; round += 1) {
        await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
        await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
        await page.getByRole('button', { name: /^Enviar \(/ }).click();
        await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
      }
      await lockTablet(page);

      await page.setViewportSize({ width: size.width, height: size.height });
      await enter(page, 'Chuy', '4444');
      await expect(page.getByTestId('cocina')).toBeVisible();
      const tickets = page.getByTestId('cocina-ticket');
      await expect(tickets).toHaveCount(TICKETS);
      // The pills' own animation is not what is measured here.
      await page.addStyleTag({ content: '*, ::backdrop { animation: none !important; }' });

      const first = await listoButtons(page).first().boundingBox();
      if (first === null) throw new Error('The first "Listo" is not on screen.');
      const x = first.x + first.width / 2;
      const y = first.y + first.height / 2;
      for (let tap = 1; tap <= TAPS; tap += 1) {
        await page.mouse.click(x, y);
        await expect(tickets).toHaveCount(TICKETS - tap);
        // One pill at a time: a new "Listo" replaces the last one.
        const undo = page.getByRole('button', { name: 'Deshacer' });
        await expect(undo).toHaveCount(1);
        const pill = await undo.boundingBox();
        expect(pill?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect((pill?.y ?? 0) + (pill?.height ?? 0)).toBeLessThanOrEqual(size.height);
        const now = await listoButtons(page).first().boundingBox();
        expect(Math.abs((now?.y ?? -999) - first.y)).toBeLessThanOrEqual(2);
        expect(Math.abs((now?.x ?? -999) - first.x)).toBeLessThanOrEqual(2);
      }
      // The pill ends by itself: still nothing moves.
      await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
        timeout: 10_000,
      });
      const after = await listoButtons(page).first().boundingBox();
      expect(Math.abs((after?.y ?? -999) - first.y)).toBeLessThanOrEqual(2);
      await expect(tickets).toHaveCount(TICKETS - TAPS);
    });
  }
});
