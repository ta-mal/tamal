import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, floorDrawn, leaveOrder, lockTablet, pairByLink, tapDish, typePin } from './helpers';
import { navigation } from './shell-helpers';
import { nextPull, serverOrders } from './two-tablets';

/**
 * #1575, #1573: a modified tablet passes a real cook's id on a "Revisado" or a "Listo" it pushes,
 * with no PIN of hers on it. The server stores it, flags the order and marks that event
 * `unproven`; no screen counts it: not the waiter's order, not Cocina, not the floor's tile. The
 * cook's own events, from her PIN on a tablet, still count. Here the "modified tablet" is a
 * tablet whose own `fetch` renames Beto's kitchen events to Chuy (a cook) as they go up. Each
 * test has its own table and tablets against the shared mock, and deletes the dishes it made.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Shared {
  id: string;
  label: string;
}

/** A Salón table only this test's tablets have: each snapshot of theirs gets it, with one id. */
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

/**
 * The modified tablet: every "Listo" and "Revisado" `forger` makes goes up in `cook`'s name. The
 * ids come from the tablet's own snapshot (its staff list).
 */
async function forgeKitchenEvents(
  context: BrowserContext,
  names: { forger: string; cook: string },
): Promise<void> {
  await context.addInitScript((who) => {
    const ids: Record<string, string> = {};
    const kinds = new Set(['kitchen_ready', 'allergy_checked']);
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      const forger = ids[who.forger];
      const cook = ids[who.cook];
      if (path.endsWith('/v1/pos/sync/push') && typeof init?.body === 'string' && forger && cook) {
        const body = JSON.parse(init.body) as {
          orders?: { events?: { kind: string; by: string }[] }[];
        };
        for (const order of body.orders ?? []) {
          for (const event of order.events ?? []) {
            if (kinds.has(event.kind) && event.by === forger) event.by = cook;
          }
        }
        return send(input, { ...init, body: JSON.stringify(body) });
      }
      const response = await send(input, init);
      if (path.endsWith('/v1/pos/snapshot') && response.ok) {
        const page = (await response.clone().json()) as {
          staff?: { id: string; display_name: string }[];
        };
        for (const person of page.staff ?? []) ids[person.display_name] = person.id;
      }
      return response;
    };
  }, names);
}

const made: string[] = [];

/** A dish of the first category, ticketed at the kitchen station. */
async function makeDish(page: Page, name: string, allergens: string[] = []): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 9500, station_id: station.id, allergens },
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
const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

const opened: BrowserContext[] = [];

async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  own: Shared,
  who: { name: string; pin: string },
  modified = false,
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1280, height: 800 },
  });
  opened.push(context);
  await shareTable(context, own);
  if (modified) await forgeKitchenEvents(context, { forger: 'Beto', cook: 'Chuy' });
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await floorDrawn(page);
  await expect(tile(page, own.label)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** Nota, then the dish's one allergen chip: the dish goes on marked (2 taps). */
async function addMarked(waiter: Page, dish: string, allergen: string): Promise<void> {
  await menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  const face = menu(waiter).locator('.pos-tile', { has: waiter.locator('b', { hasText: dish }) });
  await face.getByRole('button', { name: 'Nota' }).click();
  const sheet = waiter.getByRole('dialog', { name: dish });
  await sheet.getByRole('button', { name: `Alergia: ${allergen}` }).click();
  await expect(sheet).toBeHidden();
  await expect(
    waiter.locator('.pos-tline', { hasText: dish }).getByTestId('line-allergy'),
  ).toHaveText(`Alergia: ${allergen}`);
}

async function send(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
}

/** "Listo" on the dish's ticket, saved once its "Deshacer" is gone. */
async function markReady(cook: Page, dish: string): Promise<void> {
  const ticket = ticketOf(cook, dish);
  await expect(ticket).toHaveCount(1, { timeout: 40_000 });
  await ticket.getByRole('button', { name: /^Listo/ }).click();
  await expect(ticket).toHaveCount(0);
  await expect(cook.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
}

interface Evented {
  events: { kind: string; by: string; unproven?: boolean }[];
}

/** The `kitchen_ready` events the server holds on the table's orders. */
async function readyOnServer(page: Page, table: string) {
  const orders = (await serverOrders(page, table)) as unknown as Evented[];
  return orders.flatMap((o) => o.events.filter((e) => e.kind === 'kitchen_ready'));
}

test.describe("kitchen events in a cook's name with no PIN of hers (#1575, #1573)", () => {
  test.setTimeout(170_000);
  test.use({ actionTimeout: 20_000 });
  test.afterEach(async ({ request }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    for (const id of made.splice(0)) {
      await request
        .delete(`/v1/menu/items/${id}`, { headers: OWNER, timeout: 5_000 })
        .catch(() => undefined);
    }
  });

  test('a forged "Revisado" never reads as checked; the cook\'s own does', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [first, second] = [unique('Tlayuda'), unique('Chileatole')];
    await makeDish(page, first, ['sesame']);
    await makeDish(page, second, ['sesame']);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const cook = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' }, true);
    await tile(waiter, own.label).click();
    await expect(waiter.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
    await addMarked(waiter, first, 'Ajonjolí');
    await send(waiter);
    await addMarked(waiter, second, 'Ajonjolí');
    await send(waiter);

    // Beto's "Revisado" on the first dish goes up in Chuy's name; then Chuy, on the same
    // tablet with her own PIN, checks the second, so the server has the forged one first.
    await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(ticketOf(cook, second)).toBeVisible({ timeout: 40_000 });
    const revisado = `Alergia revisada: Mesa ${own.label}`;
    await ticketOf(cook, first).getByRole('button', { name: revisado }).click();
    await expect(ticketOf(cook, first).getByTestId('cocina-checked')).toHaveText(
      'Alergia revisada',
    );
    await lockTablet(cook);
    await enter(cook, 'Chuy', '4444');
    await expect(ticketOf(cook, second)).toBeVisible({ timeout: 40_000 });
    await ticketOf(cook, second).getByRole('button', { name: revisado }).click();
    await expect(ticketOf(cook, second).getByTestId('cocina-checked')).toHaveText(
      'Alergia revisada',
    );

    // The waiter's tablet has both once Chuy's arrived: only Chuy's own reads "Revisado".
    const lineOf = (dish: string) => waiter.locator('.pos-tline', { hasText: dish });
    await expect(lineOf(second).getByTestId('allergy-checked')).toHaveText('Revisado por cocina', {
      timeout: 40_000,
    });
    await expect(lineOf(first).getByTestId('allergy-checked')).toHaveCount(0);
  });

  test('a forged "Listo" keeps the tile "En cocina" and the ticket on Cocina', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const pozole = unique('Pozole');
    await makeDish(page, pozole);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const cook = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' }, true);
    await tile(waiter, own.label).click();
    await menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(pozole);
    await tapDish(menu(waiter).getByRole('button', { name: new RegExp(pozole) }));
    await send(waiter);
    await leaveOrder(waiter);
    await floorDrawn(waiter);
    const wait = tile(waiter, own.label).getByTestId('tile-kitchen-wait');
    await expect(wait).toHaveText(/En cocina/);

    // Beto's "Listo" goes up in Chuy's name: the server keeps it, and the waiter's tablet gets
    // it with its next pulls. The tile still waits.
    await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
    await markReady(cook, pozole);
    await expect
      .poll(async () => (await readyOnServer(page, own.id)).length, { timeout: 30_000 })
      .toBe(1);
    await nextPull(waiter);
    await nextPull(waiter);
    await expect(wait).toHaveText(/En cocina/);
    await expect(chip(waiter, own.label)).toHaveCount(0);
    // The ticket is back on Cocina once the server's copy reaches the cook's tablet: the server
    // marked the event, as it could not prove Chuy typed her PIN there.
    await expect(ticketOf(cook, pozole)).toHaveCount(1, { timeout: 40_000 });
    const marks = (await readyOnServer(page, own.id)).map((e) => e.unproven === true);
    expect(marks).toEqual([true]);

    // Chuy's own "Listo", with her PIN on that tablet: the tile says "Lista para servir".
    await lockTablet(cook);
    await enter(cook, 'Chuy', '4444');
    await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
    await markReady(cook, pozole);
    await expect(chip(waiter, own.label)).toBeVisible({ timeout: 40_000 });
  });

  // #1580: the ticket says which "Listo" the server could not prove; a manager's PIN confirms it.
  test('a manager confirms a "Listo" the server could not prove; the ticket leaves Cocina', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const birria = unique('Birria');
    await makeDish(page, birria);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const cook = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' }, true);
    await tile(waiter, own.label).click();
    await menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(birria);
    await tapDish(menu(waiter).getByRole('button', { name: new RegExp(birria) }));
    await send(waiter);
    await leaveOrder(waiter);
    await floorDrawn(waiter);

    await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
    await markReady(cook, birria);
    const doubt = ticketOf(cook, birria).getByTestId('cocina-doubt');
    await expect(doubt).toContainText('Listo de Chuy sin comprobar', { timeout: 40_000 });

    await doubt.getByRole('button', { name: 'Confirmar el Listo de Chuy' }).click();
    const sheet = cook.getByRole('dialog', { name: 'Confirmar el Listo de Chuy' });
    await expect(sheet).toBeVisible();
    const marisol = sheet.getByRole('radio', { name: 'Marisol' });
    if ((await marisol.count()) > 0) await marisol.click();
    await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
    await typePin(cook, '1111');
    await expect(sheet).toBeHidden();
    await expect(ticketOf(cook, birria)).toHaveCount(0);

    // The server keeps the "Listo" marked and the manager's vouch proven; the tile is ready.
    await expect
      .poll(
        async () => {
          const orders = (await serverOrders(page, own.id)) as unknown as Evented[];
          const events = orders.flatMap((o) => o.events);
          return events
            .filter((e) => e.kind === 'kitchen_ready' || e.kind === 'event_vouched')
            .map((e) => `${e.kind}:${String(e.unproven === true)}`);
        },
        { timeout: 30_000 },
      )
      .toEqual(['kitchen_ready:true', 'event_vouched:false']);
    await expect(chip(waiter, own.label)).toBeVisible({ timeout: 40_000 });
    // And the ticket stays off Cocina once the server's copy comes back.
    await nextPull(cook);
    await expect(ticketOf(cook, birria)).toHaveCount(0);
  });
});
