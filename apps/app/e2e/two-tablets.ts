import { type Browser, type BrowserContext, expect, type Page } from '@playwright/test';
import { enter, pairByLink, tapDish } from './helpers';

/**
 * Pieces for a test with two tablets on one table (#1259): a table only this test's tablets have,
 * a tablet of its own (a new device, a browser context), the dishes and what the server holds.
 * The mock is shared and never reset: every test makes its own table and dishes.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';

export const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

export interface Shared {
  id: string;
  label: string;
}

/** A Salón table only this test's tablets have: each snapshot of theirs gets it, with one id. */
export async function shareTable(context: BrowserContext, own: Shared): Promise<void> {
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

/** Makes a dish on the shared menu and gives its id (a caller may take it off the menu after). */
export async function makeDish(page: Page, name: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

export const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
/** The floor cell of a table: its tile and, under it, the "Mesa 6 tiene 2 cuentas" band. */
export const cell = (page: Page, label: string) => page.locator('li', { has: tile(page, label) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

export async function add(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
}

export interface ServerOrder {
  id: string;
  status: string;
  table_id: string | null;
  merged_into_order_id: string | null;
  flags: string[];
  lines: { name: string; qty: string; void: unknown }[];
  totals: { total: number };
}

/** Every order the server holds on `table`, read the way a tablet reads changes (all pages). */
export async function serverOrders(page: Page, table: string): Promise<ServerOrder[]> {
  const found: ServerOrder[] = [];
  let cursor = '0';
  for (let pages = 0; pages < 1000; pages += 1) {
    const answer = await page.request.get(
      `/v1/pos/sync/pull?location_id=${LOCATION}&cursor=${cursor}&limit=500`,
    );
    const body = (await answer.json()) as {
      changes: { orders: ServerOrder[] };
      cursor: string;
      has_more: boolean;
    };
    found.push(...body.changes.orders.filter((o) => o.table_id === table));
    if (!body.has_more) return found;
    cursor = body.cursor;
  }
  throw new Error('The mock never ended its pages.');
}

/** The table as the server holds it: its open bills and the dishes standing on them. */
export async function billsOnServer(
  page: Page,
  table: string,
): Promise<{ open: number; dishes: string[]; total: number }> {
  const orders = await serverOrders(page, table);
  const open = orders.filter((o) => o.status === 'open');
  return {
    open: open.length,
    dishes: open.flatMap((o) => o.lines.filter((l) => !l.void).map((l) => l.name)).sort(),
    total: open.reduce((sum, o) => sum + o.totals.total, 0),
  };
}

/** A tablet of its own, on the floor, signed in as Ana (or `who`). The caller closes `opened` after the test. */
export async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  own: Shared,
  opened: BrowserContext[],
  who: { name: string; pin: string } = { name: 'Ana', pin: '3333' },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
  });
  opened.push(context);
  await shareTable(context, own);
  const page = await context.newPage();
  // The table comes with the tablet's first snapshot, which starts once it is paired: wait for
  // that answer, however long the shared mock takes under load, then for the tile it brings.
  const snapshot = page.waitForResponse(
    (r) => new URL(r.url()).pathname.endsWith('/v1/pos/snapshot') && r.ok(),
    { timeout: 60_000 },
  );
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await snapshot;
  // The floor draws after the tablet's first database read, which on a loaded runner took over 5 s (#1343).
  await expect(tile(page, own.label)).toBeVisible({ timeout: 30_000 });
  return page;
}

/**
 * Waits until a pull this tablet asks for after the call has its answer: what the server held at
 * the call has then reached the tablet (it asks every 5 seconds). `page.request` calls, such as
 * `serverOrders`, are not the tablet's and do not count.
 */
export async function nextPull(page: Page): Promise<void> {
  const asked = await page.waitForRequest(
    (r) => new URL(r.url()).pathname.endsWith('/v1/pos/sync/pull'),
    { timeout: 30_000 },
  );
  await asked.response();
}
