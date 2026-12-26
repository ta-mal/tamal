import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, floorDrawn, leaveOrder, lockTablet, pairByLink, tapDish } from './helpers';
import { listOrderIds } from './server-orders';
import { navigation } from './shell-helpers';

/**
 * #1543: one tap on a tile's "Lista para servir" marks those dishes served. The mark is an order
 * fact that syncs, so the chip clears on every tablet; a dish sent later brings "En cocina" back.
 * A drink of a bar station, which nobody marks "Listo", never holds "En cocina" up. Against the
 * shared mock: each test has its own table (only its tablets see it) and archives the dishes it
 * made when it ends. The unit tests (`kitchenWait.served.test.ts`) pin the rules on fixed clocks.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Shared {
  id: string;
  label: string;
}

/** A table only this test's tablets have: each snapshot of theirs gets it, with one id. */
async function shareTable(context: BrowserContext, own: Shared): Promise<void> {
  await context.addInitScript((t) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
        return response;
      }
      if (!response.ok) return response;
      const body = (await response.clone().json()) as {
        areas: { id: string }[];
        tables: Record<string, unknown>[];
      };
      const [area] = body.areas;
      if (area === undefined) return response;
      body.tables.push({
        id: t.id,
        area_id: area.id,
        label: t.label,
        seats: 4,
        sort_order: 1000,
        is_active: true,
        version: 1,
      });
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, own);
}

const made: string[] = [];

/** A dish of the first category, ticketed at the station of `kind`. */
async function makeDish(page: Page, name: string, kind: 'kitchen' | 'bar'): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === kind,
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const chip = (page: Page, label: string) =>
  page.getByRole('button', { name: `Mesa ${label}, Lista para servir. Toca cuando la sirvas.` });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** Adds `dish` to the open order and sends it, back on Mesas. */
async function sendDish(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  await leaveOrder(page);
  await floorDrawn(page);
}

const opened: BrowserContext[] = [];

async function tablet(browser: Browser, baseURL: string | undefined, own: Shared): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
  });
  opened.push(context);
  await shareTable(context, own);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await floorDrawn(page);
  await expect(tile(page, own.label)).toBeVisible();
  return page;
}

test.describe('the served mark on a table tile (#1543)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ page }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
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

  test('one tap clears the chip on both tablets; a later send brings the clock back', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [pozole, flan] = [unique('Pozole'), unique('Flan')];
    await makeDish(page, pozole, 'kitchen');
    await makeDish(page, flan, 'kitchen');
    const a = await tablet(browser, baseURL, own);
    const b = await tablet(browser, baseURL, own);

    await sendDish(a, own.label, pozole);
    await expect(tile(a, own.label).getByTestId('tile-kitchen-wait')).toHaveText(/En cocina/);

    // The kitchen taps "Listo" (on tablet A's Cocina): both tiles say "Lista para servir".
    await navigation(a).getByRole('button', { name: 'Cocina', exact: true }).click();
    const ticket = a.getByTestId('cocina-ticket').filter({ hasText: pozole });
    await expect(ticket).toHaveCount(1);
    await ticket.getByRole('button', { name: /^Listo/ }).click();
    await expect(a.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
    await navigation(a).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(a);
    await expect(chip(a, own.label)).toBeVisible();
    await expect(chip(b, own.label)).toBeVisible({ timeout: 30_000 });

    // A wrong tap is taken back with "Deshacer": the chip comes back.
    await chip(a, own.label).click();
    const toast = a.getByTestId('floor-toast');
    await expect(toast).toContainText(`Mesa ${own.label}: servida.`);
    await expect(chip(a, own.label)).toHaveCount(0);
    await toast.getByRole('button', { name: 'Deshacer' }).click();
    await expect(chip(a, own.label)).toBeVisible();

    // The tap that stands: the tile goes back to its time open, here and on tablet B.
    await chip(a, own.label).click();
    await expect(chip(a, own.label)).toHaveCount(0);
    await expect(tile(a, own.label).getByTestId('tile-kitchen-wait')).toHaveCount(0);
    await expect(tile(a, own.label)).toContainText(/\d+ min/);
    await expect(chip(b, own.label)).toHaveCount(0, { timeout: 40_000 });
    await expect(tile(b, own.label).getByTestId('tile-kitchen-wait')).toHaveCount(0);
    await expect(tile(b, own.label)).toContainText(/\d+ min/);

    // A dish sent after the tap starts "En cocina" again.
    await sendDish(a, own.label, flan);
    await expect(tile(a, own.label).getByTestId('tile-kitchen-wait')).toHaveText(/En cocina/);
  });

  // #1550 items 3 and 4: the floor's hook hands the mark the tapper's commands at the tap. A
  // person change always goes through the lock screen, which leaves the floor: the mark is saved
  // then, in the tapper's name, and the next person gets no "Deshacer" of it.
  test('a tap then a lock within Deshacer: the mark stands, in the tapper’s name', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const pozole = unique('Pozole');
    await makeDish(page, pozole, 'kitchen');
    const staff = await page.request.get('/v1/staff?limit=200', { headers: OWNER });
    const beto = (
      (await staff.json()) as { items: { id: string; display_name: string }[] }
    ).items.find((s) => s.display_name === 'Beto');
    if (beto === undefined) throw new Error('The demo staff is missing Beto.');
    const a = await tablet(browser, baseURL, own);

    await sendDish(a, own.label, pozole);
    await navigation(a).getByRole('button', { name: 'Cocina', exact: true }).click();
    const ticket = a.getByTestId('cocina-ticket').filter({ hasText: pozole });
    await expect(ticket).toHaveCount(1);
    await ticket.getByRole('button', { name: /^Listo/ }).click();
    await expect(a.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
    await navigation(a).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(a);
    await expect(chip(a, own.label)).toBeVisible();

    // Beto taps the chip and locks the tablet at once; Ana signs in.
    await chip(a, own.label).click();
    await expect(a.getByTestId('floor-toast')).toContainText(`Mesa ${own.label}: servida.`);
    await lockTablet(a);
    await enter(a, 'Ana', '3333');
    await floorDrawn(a);
    await expect(tile(a, own.label)).toBeVisible();
    await expect(a.getByTestId('floor-toast')).toBeEmpty();
    await expect(chip(a, own.label)).toHaveCount(0);

    // On the server: one `served` mark, Beto's.
    await expect
      .poll(
        async () => {
          const [orderId] = await listOrderIds(page.request, OWNER, `table_id=${own.id}`);
          if (orderId === undefined) return [];
          const order = await page.request.get(`/v1/orders/${orderId}`, { headers: OWNER });
          const body = (await order.json()) as { events?: { kind: string; by: string }[] };
          return (body.events ?? []).filter((e) => e.kind === 'served').map((e) => e.by);
        },
        { timeout: 40_000 },
      )
      .toEqual([beto.id]);
  });

  test('a bar drink nobody marks "Listo" does not hold "En cocina" up', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [agua, taco] = [unique('Agua'), unique('Taco')];
    await makeDish(page, agua, 'bar');
    await makeDish(page, taco, 'kitchen');
    const a = await tablet(browser, baseURL, own);

    await sendDish(a, own.label, agua);
    await expect(tile(a, own.label)).toContainText(/\d+ min/);
    await expect(tile(a, own.label).getByTestId('tile-kitchen-wait')).toHaveCount(0);

    // With a dish in the kitchen too, its "Listo" alone brings the chip.
    await sendDish(a, own.label, taco);
    await expect(tile(a, own.label).getByTestId('tile-kitchen-wait')).toHaveText(/En cocina/);
    await navigation(a).getByRole('button', { name: 'Cocina', exact: true }).click();
    const ticket = a.getByTestId('cocina-ticket').filter({ hasText: taco });
    await expect(ticket).toHaveCount(1);
    await ticket.getByRole('button', { name: /^Listo/ }).click();
    await expect(a.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
    await navigation(a).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(a);
    await expect(chip(a, own.label)).toBeVisible();
  });
});
