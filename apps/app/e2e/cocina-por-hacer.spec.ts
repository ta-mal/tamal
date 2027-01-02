import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2306 (waiter loop r162, proposed, recommended default): Cocina's "Por hacer" strip adds a
 * dish across the open tickets. Eight tickets of Gringas (2, 2, 2, 2, 2, 3, 1, 4 plates) read
 * "18 × Gringa"; a Listo on one lowers it; the strip is one line of the pinned bar on a 1024x768
 * tablet. Against the shared mock: the test has its own tablet and its own dishes (archived when
 * it ends), and its tablet sees only the tickets it sold. The rules are pinned by
 * `cocinaTally.test.ts`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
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

/** One Venta rápida, paid by card first: it goes to Cocina as one ticket. */
async function sell(page: Page, plates: [string, number][]): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  for (const [dish, qty] of plates) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    for (let i = 0; i < qty; i += 1) {
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    }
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
 * The mock is shared and so is its Cocina station: this tablet's own `fetch` drops the orders the
 * server sends, so Cocina shows only what this test sold (as `cocina-rush.spec.ts` does).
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

async function boxOf(spot: Locator) {
  const box = await spot.boundingBox();
  if (box === null) throw new Error('The element has no box.');
  return box;
}

test('eight tickets of gringas read "18 × Gringa" on one pinned line, and a Listo lowers it (TM-2306)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const gringa = unique('Gringa');
  const agua = unique('Agua');
  await makeDish(page, gringa);
  await makeDish(page, agua);

  await keepSalesOnTablet(page);
  await ownOrdersOnly(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  const plates = [2, 2, 2, 2, 2, 3, 1, 4];
  for (const [n, qty] of plates.entries()) {
    await sell(
      page,
      n === 0
        ? [
            [gringa, qty],
            [agua, 1],
          ]
        : [[gringa, qty]],
    );
  }

  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  const cards = page.getByTestId('cocina-ticket').filter({ hasText: gringa });
  await expect(cards).toHaveCount(plates.length);

  const strip = page.getByTestId('cocina-todo');
  const items = strip.getByRole('listitem');
  await expect(strip).toContainText('Por hacer:');
  await expect(items.nth(0)).toHaveText(`18 × ${gringa}`);
  await expect(items.nth(1)).toHaveText(`1 × ${agua}`);

  // One line of the pinned bar: it is in the bar, no taller than one row, and stays on screen
  // while the tickets scroll.
  const bar = page.locator('.cocina-bar');
  await expect(strip).toBeInViewport({ ratio: 1 });
  expect((await boxOf(strip)).height).toBeLessThan(50);
  const barBefore = await boxOf(bar);
  expect(barBefore.x + barBefore.width).toBeLessThanOrEqual(1024);
  await page.locator('.panel').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(strip).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('cocina-listas-chip')).toBeInViewport({ ratio: 1 });
  expect((await boxOf(bar)).height).toBe(barBefore.height);

  // The first ticket (2 gringas and the agua) is marked Listo: its plates leave the strip, and
  // the undo pill floats over the bottom without moving the bar.
  await page.locator('.panel').evaluate((el) => {
    el.scrollTop = 0;
  });
  await cards
    .first()
    .getByRole('button', { name: /^Listo/ })
    .click();
  await expect(page.locator('.cocina-toasts .cocina-undo').first()).toBeVisible();
  await expect(items).toHaveCount(1);
  await expect(items.nth(0)).toHaveText(`16 × ${gringa}`);
  expect((await boxOf(bar)).height).toBe(barBefore.height);
});

test.afterEach(async ({ page }) => {
  for (const id of made.splice(0)) {
    await page.request
      .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false }, timeout: 5_000 })
      .catch(() => undefined);
  }
});
