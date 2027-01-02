import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2254 (waiter loop r148, proposed, recommended default): a rush of 15 tickets on a 1024x768
 * tablet. A ticket is as tall as its own dishes, so 6 or more show whole at once; "Listo" never
 * covers a dish of its own ticket; the chips and the count stay pinned while the grid scrolls;
 * and on a ticket taller than the screen "Listo" stays reachable (#1924). Against the shared
 * mock: the test has its own tablet and its own dishes, and archives the dishes when it ends.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
// TM-2335: 4 characters, so a rush dish's name ("1 × Rush31 ab12") fits the first line of a
// 280 px ticket beside the "Pasar a…" button, as it did without the button.
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 6)}`;
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const made: string[] = [];

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4500 },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

/** One Venta rápida of these dishes, paid by card first: it goes to Cocina as one ticket. */
async function sell(page: Page, dishes: string[]): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  for (const dish of dishes) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  }
  await ticket(page)
    .getByRole('button', { name: /^Cobrar/ })
    .click();
  await expect(pay(page)).toBeVisible();
  await pay(page).getByRole('radio', { name: 'Tarjeta' }).click();
  await pay(page)
    .getByRole('button', { name: /^Cobrar \$/ })
    .click();
  const done = page.getByRole('dialog', { name: 'Cobrado' });
  await expect(done.getByTestId('pickup-number')).toBeVisible();
  await done.getByRole('button', { name: 'Listo' }).click();
  await expect(done).toHaveCount(0);
}

/**
 * The mock is shared and so is its Cocina station: tickets other tests sent reach every tablet
 * that pulls, and would sit ahead of ours in shared rows. This tablet's own `fetch` drops the
 * orders the server sends (the snapshot's and every pull's), so Cocina shows only what this test
 * sold on the tablet (as `cocina-listo-fijo.spec.ts` does). In the page, before the app loads.
 */
async function ownOrdersOnly(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      const snapshot = path.endsWith('/v1/pos/snapshot');
      if (!response.ok || (!snapshot && !path.endsWith('/v1/pos/sync/pull'))) return response;
      const body = (await response.clone().json()) as Record<string, unknown>;
      if (snapshot) {
        body.open_orders = [];
        body.shift_orders = [];
      } else if (typeof body.changes === 'object' && body.changes !== null) {
        (body.changes as Record<string, unknown>).orders = [];
      }
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  });
}

/** One frame later, so a scroll or a resize has settled before anything is measured. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => {
          done();
        });
      }),
  );
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(spot: Locator): Promise<Box> {
  const box = await spot.boundingBox();
  if (box === null) throw new Error('The element has no box.');
  return box;
}

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Every ticket's Listo against every dish of its own ticket: no two boxes may overlap. */
async function nothingCovered(page: Page): Promise<number> {
  let checked = 0;
  for (const card of await page.getByTestId('cocina-ticket').all()) {
    const ready = await boxOf(card.getByRole('button', { name: /^Listo/ }));
    for (const line of await card.getByTestId('cocina-line').all()) {
      expect(overlap(ready, await boxOf(line)), 'Listo covers a dish of its own ticket').toBe(
        false,
      );
      checked += 1;
    }
  }
  return checked;
}

test('a rush of 15 tickets on a tablet: short cards, 6 or more on screen, Listo over no dish, chips pinned (TM-2254)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  // Fifteen sales of one or two dishes, and a sixteenth of three (the tall one, later).
  const sizes = [1, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 2];
  const sales: string[][] = [];
  for (const [n, size] of sizes.entries()) {
    const dishes = Array.from({ length: size }, (_, i) => unique(`Rush${n}${i}`));
    for (const dish of dishes) await makeDish(page, dish);
    sales.push(dishes);
  }
  const tall = [unique('Alta0'), unique('Alta1'), unique('Alta2')];
  for (const dish of tall) await makeDish(page, dish);
  sales.push(tall);

  await keepSalesOnTablet(page);
  await ownOrdersOnly(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  for (const dishes of sales) await sell(page, dishes);

  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  const wall = page.getByTestId('cocina');
  await expect(wall).toBeVisible();
  const cards = page.getByTestId('cocina-ticket').filter({ hasText: /Rush|Alta/ });
  await expect(cards).toHaveCount(sales.length);
  // The count is the number on screen: only this test's tickets (see ownOrdersOnly).
  await expect
    .poll(async () => {
      const text = (await page.locator('.cocina-count').textContent()) ?? '';
      return Number.parseInt(/\d+/.exec(text)?.[0] ?? '-1', 10);
    })
    .toBe(sales.length);

  // The settled screen: nothing moves one frame later.
  const bar = page.locator('.cocina-bar');
  await expect(bar).toBeInViewport({ ratio: 1 });
  await settle(page);
  const barBottom = (await boxOf(bar)).y + (await boxOf(bar)).height;

  // Tapping Listo shows the undo pill floating over the bottom (TM-2122): the pinned bar stays
  // one row.
  const before = (await boxOf(bar)).height;
  await cards
    .filter({ hasText: sales[14]?.[0] ?? '' })
    .getByRole('button', { name: /^Listo/ })
    .click();
  await expect(page.locator('.cocina-toasts .cocina-undo').first()).toBeVisible();
  expect((await boxOf(bar)).height).toBe(before);

  await page.locator('.panel').evaluate((el) => {
    el.scrollTop = 0;
  });
  await settle(page);

  // A one-dish ticket is short, and a rush shows 6 or more tickets whole.
  const oneDish = cards.filter({ hasText: sales[0]?.[0] ?? '' });
  expect((await boxOf(oneDish)).height).toBeLessThan(260);
  let whole = 0;
  for (const card of await cards.all()) {
    const box = await boxOf(card);
    if (box.y >= barBottom - 1 && box.y + box.height <= 768) whole += 1;
  }
  expect(whole).toBeGreaterThanOrEqual(6);

  // No Listo sits on a dish of its own ticket, at the top and after scrolling.
  expect(await nothingCovered(page)).toBeGreaterThan(15);
  await page.locator('.panel').evaluate((el) => {
    el.scrollTop = 300;
  });
  await settle(page);
  await nothingCovered(page);

  // Scrolled to the bottom of the queue, the chips and the count are still on screen.
  await page.locator('.panel').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await settle(page);
  await expect(page.getByTestId('cocina-listas-chip')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.cocina-count')).toBeInViewport({ ratio: 1 });
  expect(await page.locator('.panel').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  // A short ticket keeps Listo in its own flow; it is not marked tall.
  await expect(oneDish).toHaveAttribute('data-tall', 'false');

  // A ticket taller than the screen keeps Listo reachable (#1924): squeeze the screen.
  await page.setViewportSize({ width: 1024, height: 300 });
  const long = cards.filter({ hasText: tall[0] ?? '' });
  await expect(long).toHaveAttribute('data-tall', 'true');
  await long.scrollIntoViewIfNeeded();
  await page.locator('.panel').evaluate(
    (el, id) => {
      const card = el.querySelector(`[data-order="${id}"]`);
      if (card instanceof HTMLElement) el.scrollTop = card.offsetTop;
    },
    await long.getAttribute('data-order'),
  );
  await settle(page);
  const ready = long.getByRole('button', { name: /^Listo/ });
  await expect(ready).toBeInViewport({ ratio: 1 });
  // The ticket ends below the fold, yet its Listo is on screen: it is stuck to the bottom.
  const card = await boxOf(long);
  expect(card.y + card.height).toBeGreaterThan(300);
});

test.afterEach(async ({ page }) => {
  for (const id of made.splice(0)) {
    await page.request
      .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false }, timeout: 5_000 })
      .catch(() => undefined);
  }
});
