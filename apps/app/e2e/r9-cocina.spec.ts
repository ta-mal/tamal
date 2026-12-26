import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { shot } from './r7-helpers';
import { navigation } from './shell-helpers';

/**
 * #1425 and #1432 on the Cocina screen: "Listo" can be taken back ("Deshacer", saved after 5 s),
 * the tickets use the whole width of the screen (3 or more in a row on a tablet), and the screen
 * has no greeting block and no doubled title above them. Every test pairs a tablet and uses a
 * table and a dish of its own (the mock is shared and never resets).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

const SIZES = [
  { name: 'tablet-1280x800', width: 1280, height: 800 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-360x640', width: 360, height: 640 },
] as const;

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
}

async function addAndSend(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  // A phone's order bar shows no "Enviado" line: "Todo enviado" is in the page on every size.
  await expect(page.locator('.pos-all-sent').first()).toBeAttached();
}

/** A tablet with `sends` tickets of one dish on a table of its own, and Cocina open. */
async function cocinaWith(
  page: Page,
  size: { width: number; height: number },
  sends: number,
): Promise<string> {
  await page.setViewportSize(size);
  const label = await giveOwnTable(page);
  const dish = unique('Pozole');
  await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await addAndSend(page, dish);
  for (let more = 1; more < sends; more += 1) {
    await orderOpened(page);
    await addAndSend(page, dish);
  }
  // A phone's order screen has no bar of places: back to the tables first.
  if (size.width <= 720) await page.locator('.pos-back-button').click();
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-ticket').filter({ hasText: dish })).toHaveCount(sends);
  return dish;
}

const ticketsOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

for (const size of SIZES) {
  const wide = size.width > 720;
  test.describe(`${size.name}: Cocina (#1425, #1432)`, () => {
    test('the wall uses the screen: no greeting, one title, tickets side by side', async ({
      page,
    }) => {
      test.setTimeout(150_000);
      const dish = await cocinaWith(page, size, 3);
      await shot(page, 'r9-cocina');
      // No greeting block: its words are for a screen reader (a 1 px box).
      const hello = await page.getByRole('heading', { name: 'Hola, Beto' }).boundingBox();
      expect(hello?.height ?? 99, 'the greeting takes no room').toBeLessThanOrEqual(2);
      // The title is not said twice: "Cocina" shows only as the rail's label and the tab.
      const head = await page.locator('.module-head').first().boundingBox();
      expect(head === null || head.height <= 2, 'no title block above the tickets').toBe(true);
      await expect(page.locator('.module-lead')).toHaveCount(0);
      // The wall is shared with other tests' tickets: the first ones of the wall, whoever's.
      expect(dish).not.toBe('');
      const tickets = page.getByTestId('cocina-ticket');
      const first = await tickets.nth(0).boundingBox();
      if (wide) {
        // Three tickets in the first row, using the width the screen has.
        const tops = await Promise.all(
          [0, 1, 2].map(async (n) => (await tickets.nth(n).boundingBox())?.y),
        );
        expect(new Set(tops.map((t) => Math.round(t ?? -1))).size, 'one row of three').toBe(1);
        const wall = await page.getByTestId('cocina').boundingBox();
        const panel = await page.locator('.panel').first().boundingBox();
        expect(
          (wall?.x ?? 0) + (wall?.width ?? 0),
          'the wall reaches the right edge of the panel',
        ).toBeGreaterThanOrEqual((panel?.x ?? 0) + (panel?.width ?? 0) - 48);
      } else {
        // A phone: the first ticket starts right under the bar of tickets (no greeting, no title),
        // and its dishes are in the window.
        // Measured from the bar: the sync chips above it are as many as the state calls for
        // (TM-1563: this tablet's sales are kept on it, "No se pudo sincronizar · 1 sin subir").
        const bar = await page.locator('.cocina-bar').boundingBox();
        const under = (first?.y ?? 999) - ((bar?.y ?? 0) + (bar?.height ?? 0));
        expect(under, 'the first ticket starts right under the bar').toBeLessThan(48);
        expect(first?.y ?? 999, 'the first ticket starts high').toBeLessThan(size.height * 0.5);
        await expect(tickets.nth(0).locator('.cocina-lines')).toBeInViewport({ ratio: 1 });
      }
    });

    test('"Listo" can be taken back with "Deshacer" and is saved after a moment', async ({
      page,
    }) => {
      test.setTimeout(150_000);
      const dish = await cocinaWith(page, size, 2);
      const tickets = ticketsOf(page, dish);
      await tickets
        .nth(0)
        .getByRole('button', { name: /^Listo/ })
        .click();
      await expect(tickets).toHaveCount(1);
      const undo = page.getByRole('button', { name: 'Deshacer' });
      await expect(undo).toBeVisible();
      await shot(page, 'r9-cocina-undo');
      await undo.click();
      await expect(tickets).toHaveCount(2);
      await expect(undo).toHaveCount(0);

      // Not taken back: the notice goes after its 5 s, the ticket stays gone, also after a reload.
      await tickets
        .nth(0)
        .getByRole('button', { name: /^Listo/ })
        .click();
      await expect(tickets).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(tickets).toHaveCount(1);
      await page.reload();
      await enter(page, 'Beto', '2222');
      await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
      await expect(page.getByTestId('cocina')).toBeVisible();
      await expect(ticketsOf(page, dish)).toHaveCount(1);
    });
  });
}
