import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { backToTable, enter, lockTablet, pairByLink, tapDish, typePin } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2195 (proposed, recommended default, waiter loop r140): Ana's tablet loses wifi, Marisol
 * voids the dish on another tablet, Ana (still seeing it) taps Rehacer. When Ana's tablet syncs,
 * the void stands, the server keeps the remake and flags the order `remake_after_void`, Ana reads
 * "Tu Rehacer de … no se hizo: lo anularon." with "Volver a pedir" (the dish again as a new line,
 * ready to send), and Cocina shows the REHACER as "Rehacer cancelado · platillo anulado", never
 * as work to do. Against the shared mock: the two tablets share a table only this test has, the
 * dish is the test's own and is archived when it ends. The rule is pinned on fixed clocks by
 * `remakeAfterVoid.test.ts`, `kitchenDocs.remakeVoided.test.ts` and the pos-core vectors.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];
const opened: BrowserContext[] = [];

interface Shared {
  id: string;
  label: string;
}

/** A Salón table only this test's tablets have, and a printer that always prints. */
async function prepare(context: BrowserContext, own: Shared): Promise<void> {
  await context.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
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
    data: { name, category_id: first.id, price: 8500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

interface ServerOrder {
  table_id: string | null;
  flags: string[];
  lines: { name: string; void: unknown; sent_at: string | null }[];
  events: { kind: string }[];
}

/** The server's orders of `table`, page after page (the shared mock has many). */
async function serverOrders(page: Page, table: string): Promise<ServerOrder[]> {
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

/** What the server holds of the dish on the table, in a few words a failing test prints. */
async function serverSays(page: Page, table: string, dish: string): Promise<string> {
  const orders = await serverOrders(page, table);
  const order = orders.at(-1);
  if (order === undefined) return 'none';
  const line = order.lines.find((l) => l.name === dish);
  const state =
    line === undefined ? 'no-line' : line.void ? 'voided' : line.sent_at ? 'sent' : 'unsent';
  const remakes = order.events.filter((e) => e.kind === 'line_remade').length;
  const flagged = order.flags.includes('remake_after_void') ? 'flagged' : 'unflagged';
  return `${state} remakes=${String(remakes)} ${flagged}`;
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

/**
 * A tablet left untouched for 3 minutes locks itself (`IDLE_MS`) while the other tablet works:
 * its person types the PIN again and lands back where they were.
 */
async function awake(page: Page, name: string, pin: string): Promise<void> {
  const ask = page.getByText(`Hola, ${name}. Escribe tu PIN.`);
  if (!(await ask.isVisible())) return;
  await typePin(page, pin);
  await expect(ask).toHaveCount(0);
}

async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  own: Shared,
  who: { name: string; pin: string },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
  });
  opened.push(context);
  await prepare(context, own);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await expect(tile(page, own.label)).toBeVisible();
  return page;
}

test.describe('a Rehacer after another tablet voided the dish (TM-2195)', () => {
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

  test('the void stands, the waiter is told and may order it again, Cocina shows it cancelled', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const dish = unique('Gringa');
    await makeDish(page, dish);
    const a = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const b = await tablet(browser, baseURL, own, { name: 'Marisol', pin: '1111' });

    // Ana rings the dish and sends it; both tablets hold it.
    await tile(a, own.label).click();
    await menu(a).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(a).getByRole('button', { name: new RegExp(dish) }));
    await ticket(a).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(a);
    await expect(ticket(a).getByText('Todo enviado')).toBeVisible();
    await expect
      .poll(() => serverSays(a, own.id, dish), { timeout: 30_000 })
      .toBe('sent remakes=0 unflagged');

    // Ana's tablet loses wifi; Marisol voids the dish on hers.
    await a.context().setOffline(true);
    await expect(tile(b, own.label)).toContainText('$85.00', { timeout: 30_000 });
    await tile(b, own.label).click();
    await ticket(b)
      .getByRole('button', { name: `Anular ${dish}` })
      .click();
    const voiding = b.getByRole('dialog', { name: /^Anular / });
    await voiding.getByRole('radio', { name: 'Se capturó mal' }).click();
    await voiding.getByRole('radio', { name: 'No, no se preparó' }).click();
    await expect(voiding).toHaveCount(0);
    await expect
      .poll(() => serverSays(b, own.id, dish), { timeout: 30_000 })
      .toBe('voided remakes=0 unflagged');

    // Ana, still offline and still seeing the dish, remakes it: Rehacer, Salió mal, Enviar.
    await awake(a, 'Ana', '3333');
    await ticket(a)
      .getByRole('button', { name: `Rehacer ${dish}`, exact: true })
      .click();
    const sheet = a.getByRole('dialog', { name: `Rehacer ${dish}` });
    await sheet.getByRole('radio', { name: 'Salió mal' }).click();
    await sheet.getByRole('button', { name: 'Enviar a cocina' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(
      a.getByRole('status').filter({ hasText: 'Rehacer enviado a cocina.' }),
    ).toHaveCount(1);

    // Wifi comes back: the void stands, the server keeps the remake and flags the order.
    await a.context().setOffline(false);
    await expect
      .poll(() => serverSays(a, own.id, dish), { timeout: 45_000 })
      .toBe('voided remakes=1 flagged');
    const notice = a.getByTestId('remake-voided');
    await expect(notice).toHaveText(
      new RegExp(`^Tu Rehacer de ${dish} no se hizo: lo anularon\\.`),
      { timeout: 30_000 },
    );
    await expect(a.getByTestId('order-total')).toHaveText('$0.00');
    // Marisol's tablet is not told: the remake was not hers.
    await expect(b.getByTestId('remake-voided')).toHaveCount(0);

    // Cocina: the REHACER reads as cancelled, never as work to do.
    await lockTablet(b);
    await enter(b, 'Beto', '2222');
    await navigation(b).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(b.getByTestId('cocina')).toBeVisible();
    const redo = b
      .getByTestId('cocina-ticket')
      .filter({ hasText: dish })
      .filter({ has: b.getByTestId('cocina-remake-tag') });
    await expect(redo).toHaveCount(1, { timeout: 30_000 });
    await expect(redo.getByTestId('cocina-remake-cancelled')).toHaveText(
      'Rehacer cancelado · platillo anulado',
    );
    await expect(redo).not.toContainText('NO PREPARAR');
    await expect(redo.getByTestId('cocina-remake-replaces')).toHaveCount(0);
    await expect(redo.getByRole('button', { name: /^Listo/ })).toHaveCount(0);
    await expect(redo.getByRole('button', { name: /^Quitar anulada/ })).toHaveText('Quitar');

    // "Volver a pedir": the dish is a new line, ready to send; the notice is answered.
    await awake(a, 'Ana', '3333');
    await notice.getByRole('button', { name: `Volver a pedir ${dish}` }).click();
    await expect(notice).toHaveCount(0);
    await expect(ticket(a).getByRole('button', { name: 'Enviar (1)' })).toBeVisible();
    await expect(a.getByTestId('order-total')).toHaveText('$85.00');
  });
});
