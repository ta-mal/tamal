import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  leaveOrder,
  pairByLink,
  tapDish,
  tapTable,
} from './helpers';

/**
 * #1263: the floor of a tablet shows its tables first. At 1280 x 800 a waiter saw one row of
 * tables (the greeting and the module's title took 270 px), the floor was an 800 px column with
 * nothing beside it, and "Cambiar de mesa" asked for a tap on a table that was below the fold.
 * Every test uses tables of its own and keeps its sales on its own tablet (the mock is shared).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 800, height: 1280 },
  // #1281: the phones too.
  { width: 390, height: 844 },
  { width: 390, height: 667 },
  { width: 360, height: 640 },
];

async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no categories.');
  const name = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000 },
  });
  expect(made.ok()).toBe(true);
  return name;
}

/** Ana (who holds a table) or Beto (who holds none) is in, in a window of `size`. */
async function floor(
  page: Page,
  size: { width: number; height: number },
  who: 'Ana' | 'Beto' = 'Ana',
) {
  const labels = [await giveOwnTable(page), await giveOwnTable(page), await giveOwnTable(page)];
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  await page.setViewportSize(size);
  await pairByLink(page);
  await enter(page, who, who === 'Ana' ? '3333' : '2222');
  // The floor draws after the first database read: over 5 s on a loaded runner (#1343).
  await expect(page.locator('.pos-table').first()).toBeVisible({ timeout: 30_000 });
  return { labels: labels as [string, string, string], dish };
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** `TAMAL_SHOTS=<folder>` takes pictures too (`TAMAL_SHOT_TAG` names them: before, after). */
async function shot(page: Page, name: string): Promise<void> {
  const out = process.env.TAMAL_SHOTS;
  if (out === undefined) return;
  const size = page.viewportSize();
  const tag = process.env.TAMAL_SHOT_TAG ?? 'after';
  await page.screenshot({
    path: `${out}/${tag}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

/** The distinct rows of tiles that lie whole in the first screen (the window, scrolled to top). */
async function rowsInView(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const tops = new Set<number>();
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.top >= 0 && r.bottom <= window.innerHeight) tops.add(Math.round(r.top));
    }
    return tops.size;
  }, selector);
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test.describe(`the floor at ${tag} (#1263)`, () => {
    test('at least two rows of tables in the first screen, and the floor uses the width', async ({
      page,
    }) => {
      // Beto holds no table: the whole floor, with the demo's orders that have no table above it.
      await floor(page, size, 'Beto');
      await shot(page, 'floor');
      expect(await rowsInView(page, '.pos-table'), 'rows of tables').toBeGreaterThanOrEqual(2);
      const wide = await page.evaluate(() => {
        const floorBox = document.querySelector('.pos-floor')?.getBoundingClientRect();
        const pane = document.querySelector('.panel')?.getBoundingClientRect();
        return floorBox === undefined || pane === undefined ? 0 : floorBox.width / pane.width;
      });
      // (A phone's panel has its own padding: the width check is for tablets.)
      if (size.width > 720) {
        expect(wide, 'the floor takes the width of the panel').toBeGreaterThanOrEqual(0.85);
      }
    });

    test('Cambiar de mesa: three free tables to tap are in the first screen, no scrolling', async ({
      page,
    }) => {
      const { labels, dish } = await floor(page, size);
      const [first] = labels;
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      // TM-2025: the floor still moves while the first pull ends: tap once it has settled.
      await tapTable(page, tile(page, first), menu);
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu.getByRole('button', { name: dish }));
      await expect(page.getByTestId('order-total')).toHaveText('$40.00');
      await leaveOrder(page);
      // The floor moves while the sync chip settles after the sale: tap once it has (#1581).
      await keptSalesSettled(page);
      await page.getByRole('button', { name: `Acciones de Mesa ${first}` }).click();
      await page
        .getByRole('dialog', { name: `Mesa ${first}` })
        .getByRole('button', { name: 'Cambiar de mesa' })
        .click();
      await expect(page.getByTestId('pick-bar')).toBeVisible();
      await expect
        .poll(() => page.locator('.pos-table.is-pick').count(), 'free tables listed')
        .toBeGreaterThanOrEqual(3);
      await shot(page, 'floor-move');
      const seen = await page.evaluate(() => {
        const wholeIn = (section: Element) =>
          [...section.querySelectorAll('.pos-table.is-pick')].filter((el) => {
            const r = el.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= window.innerHeight;
          }).length;
        const counts = [...document.querySelectorAll('.pos-area')].map(wholeIn);
        return { tables: counts.reduce((a, b) => a + b, 0), areas: counts.filter(Boolean).length };
      });
      expect(seen.tables, 'free tables whole in the first screen').toBeGreaterThanOrEqual(3);
      // The free tables of every area are there, not only the first one's.
      // (A 640 px phone shows seven free tables of Salón first; Terraza is one scroll away, with
      // the banner staying in view: checked below.)
      expect(seen.areas, 'areas with a free table in the first screen').toBeGreaterThanOrEqual(
        size.height < 700 && size.width < 721 ? 1 : 2,
      );
      const bar = await page.getByTestId('pick-bar').boundingBox();
      await page.mouse.wheel(0, 3000);
      await page.waitForTimeout(300);
      const after = await page.getByTestId('pick-bar').boundingBox();
      expect(
        after?.y ?? -1,
        'the banner stays in view while the tables scroll',
      ).toBeGreaterThanOrEqual(0);
      expect(after?.y ?? 9999).toBeLessThan((bar?.y ?? 0) + 200);
    });
  });
}
