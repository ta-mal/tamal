import { randomUUID } from 'node:crypto';
import { acceptOpenTablesAsk, type Browser, type BrowserContext, expect, type Page } from './base';
import { addedNoticeGone, enter, openPay, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * The rig of the offline drill (#177, `offline-drill.spec.ts`): tablets that share a set of
 * tables only this test has, the dishes, the steps a person takes, and what the server holds.
 * The mock is shared and never reset, so every table, dish and device here is the test's own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';

export interface Table {
  id: string;
  label: string;
}

export const newTable = (): Table => ({
  id: randomUUID(),
  label: `M${Math.random().toString(36).slice(2, 7)}`,
});

export interface Dish {
  id: string;
  name: string;
  cents: number;
}

/** A dish only this test has, in the first category; `dropDishes` archives it at the end. */
export async function makeDish(page: Page, base: string, cents: number): Promise<Dish> {
  const name = `${base} ${Math.random().toString(36).slice(2, 7)}`;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: cents },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name, cents };
}

export async function dropDishes(page: Page, dishes: Dish[]): Promise<void> {
  for (const dish of dishes) {
    await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
  }
}

export interface Device {
  page: Page;
  id: string;
  name: string;
}

/**
 * A paired device of its own, signed in as `who`: every snapshot it takes brings `tables` (the
 * page's own `fetch` adds them, so a closing context cannot skip it, #759), and a printer that
 * prints everything stands in for the native one, so Enviar goes back to Mesas as on a real
 * tablet. The caller closes `opened` after the test.
 */
export async function device(
  browser: Browser,
  baseURL: string | undefined,
  tables: Table[],
  who: { name: string; pin: string },
  opened: BrowserContext[],
): Promise<Device> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1180, height: 820 },
  });
  opened.push(context);
  await context.addInitScript((own) => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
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
      own.forEach((t, at) => {
        body.tables.push({
          id: t.id,
          area_id: area.id,
          label: t.label,
          seats: 4,
          sort_order: 1000 + at,
          is_active: true,
          version: 1,
        });
      });
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, tables);
  const page = await context.newPage();
  await acceptOpenTablesAsk(page);
  const snapshot = page.waitForResponse(
    (r) => new URL(r.url()).pathname.endsWith('/v1/pos/snapshot') && r.ok(),
    { timeout: 60_000 },
  );
  const id = await pairByLink(page);
  await enter(page, who.name, who.pin);
  await snapshot;
  return { page, id, name: who.name };
}

export const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

/** Adds a dish to the open order and waits for its "added" notice to go (the lines settle). */
export async function add(page: Page, dish: Dish): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish.name) }));
  await addedNoticeGone(page, dish.name);
}

/** Enviar: the round goes to the kitchen and the tablet goes back to Mesas. */
export async function send(page: Page): Promise<void> {
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(page.getByTestId('sent-toast')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toBeVisible();
}

/** A free table: guests, the dishes, Enviar. Ends on Mesas. */
export async function sell(page: Page, table: Table, dishes: Dish[]): Promise<void> {
  await tile(page, table.label).click();
  await page.getByRole('button', { name: '2 personas' }).click();
  for (const dish of dishes) await add(page, dish);
  await send(page);
}

/** Opens a table's order from Mesas and waits until it is drawn. */
export async function openTable(page: Page, table: Table): Promise<void> {
  await tile(page, table.label).click();
  await expect(page.getByRole('status').filter({ hasText: 'Abriendo el pedido' })).toHaveCount(0);
  await expect(menu(page)).toBeVisible();
}

export const paySheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

const cobrar = (page: Page) => page.locator('.pos-pay-button');

/** Cash, exact, from the order screen: the last part closes the bill and goes to Mesas. */
export async function payExact(page: Page): Promise<void> {
  await openPay(page, cobrar(page));
  await paySheet(page).getByRole('button', { name: 'Exacto', exact: true }).click();
  await expect(paySheet(page)).toBeHidden();
}

/**
 * Card for the rest of the bill, with a tip in pesos or none; `button` is the charge as its
 * button says it, tip included ("Cobrar $68.00"). The bill closes.
 */
export async function payCard(page: Page, tip: string | null, button: string): Promise<void> {
  await openPay(page, cobrar(page));
  const pay = paySheet(page);
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  if (tip !== null) {
    await pay.getByRole('button', { name: 'Otra', exact: true }).click();
    await pay.getByLabel('Monto de la propina').fill(tip);
  }
  await pay.getByRole('button', { name: button }).click();
  // The bill closed: "Cuenta cerrada", then Listo once the receipt has its outcome (#1172).
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
}

/** Back to Mesas from an order or the cash screen, by the navigation. */
export async function toFloor(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toBeVisible();
}

/** Caja: opens this register's shift with `float` pesos, offline or not. Ends on Mesas. */
export async function openShift(page: Page, float: string): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await page.getByLabel('Fondo de caja').fill(float);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
  await toFloor(page);
}

/**
 * Caja: closes the shift counting `fives` bills of $500 and nothing else, and checks the corte
 * the tablet shows by itself (the drawer held exactly what it should). Ends on Mesas.
 */
export async function closeShift(page: Page, fives: number, expected: string): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  await count.getByLabel('Cuántos $500.00').fill(String(fives));
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  await expect(page.getByTestId('result-expected')).toHaveText(expected);
  await expect(page.getByTestId('result-counted')).toHaveText(expected);
  await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await toFloor(page);
}

export const offlineChip = (page: Page) =>
  page.getByRole('button', { name: 'Sin internet · se guarda aquí' });

/** A tablet back online that handed everything over: no "N sin subir", and "Al día". */
export async function drained(page: Page): Promise<void> {
  await expect(page.getByTestId('outbox-count').filter({ visible: true })).toHaveCount(0, {
    timeout: 60_000,
  });
  await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 30_000 });
}

export interface Line {
  id: string;
  menu_item_id: string;
  name: string;
  qty: string;
  void: { by: string; authorized_by: string | null } | null;
  sent_at: string | null;
}

export interface ServerOrder {
  id: string;
  status: string;
  table_id: string | null;
  flags: unknown[];
  lines: Line[];
  payments: {
    id: string;
    shift_id: string;
    method: string;
    amount: number;
    tip: number;
    reversal: unknown;
  }[];
  events: { id: string; kind: string }[];
  checks: { id: string }[];
  totals: { total: number };
}

/** What one table's order must be on the server, by the hand count. */
export interface Want {
  dishes: Dish[];
  total: number;
  /** [method, amount, tip, shift id], every payment, none reversed. */
  payments: [string, number, number, string][];
  flags: string[];
}

/** The table has exactly one order, closed, and it is what the hand count says. */
export function expectOrder(orders: ServerOrder[], label: string, want: Want): ServerOrder {
  expect(orders, `${label} has one order`).toHaveLength(1);
  const [o] = orders;
  if (o === undefined) throw new Error(`${label} has no order.`);
  expect(o.status, label).toBe('closed');
  // The mock knows only its demo dishes as the catalog (`state.py` `_CONTEXT`), so a dish a test
  // made is `unknown_menu_item` there; the real server reads its own catalog.
  // TODO: #1975 drop this filter once the mock reads its live menu.
  const flags = o.flags.filter((f) => f !== 'unknown_menu_item');
  expect(flags, `${label}'s flags`).toEqual(want.flags);
  const live = o.lines.filter((l) => l.void === null);
  expect(live.map((l) => [l.name, l.menu_item_id]).sort(), `${label}'s dishes`).toEqual(
    want.dishes.map((d) => [d.name, d.id]).sort(),
  );
  expect(
    o.lines.every((l) => l.sent_at !== null),
    `${label}: every dish was sent`,
  ).toBe(true);
  expect(o.totals.total, `${label}'s total`).toBe(want.total);
  const paid = o.payments.map((p) => [p.method, p.amount, p.tip, p.shift_id, p.reversal]).sort();
  expect(paid, `${label}'s payments`).toEqual(want.payments.map((p) => [...p, null]).sort());
  return o;
}

export interface ServerShift {
  id: string;
  device_id: string;
  status: string;
  flags: unknown[];
  close: { counted_cash: number; expected_cash: number; difference: number } | null;
}

/**
 * What the server holds, read as a tablet pulls: every order on `tables` or with a line of
 * `dishes` (this test's own, so an order off its tables still shows), and the shifts of `devices`.
 */
export async function serverHolds(
  page: Page,
  tables: Table[],
  devices: string[],
  dishes: Dish[] = [],
): Promise<{ orders: ServerOrder[]; shifts: ServerShift[] }> {
  const ids = new Set(tables.map((t) => t.id));
  const ours = new Set(dishes.map((d) => d.id));
  const orders = new Map<string, ServerOrder>();
  const shifts = new Map<string, ServerShift>();
  let cursor = '0';
  for (let pages = 0; pages < 1000; pages += 1) {
    const answer = await page.request.get(
      `/v1/pos/sync/pull?location_id=${LOCATION}&cursor=${cursor}&limit=500`,
    );
    const body = (await answer.json()) as {
      changes: { orders: ServerOrder[]; shifts?: ServerShift[] };
      cursor: string;
      has_more: boolean;
    };
    // A later page has the later copy of a document: keep the last one seen.
    for (const o of body.changes.orders) {
      const onOurs = o.table_id !== null && ids.has(o.table_id);
      if (onOurs || o.lines.some((l) => ours.has(l.menu_item_id))) orders.set(o.id, o);
    }
    for (const s of body.changes.shifts ?? []) {
      if (devices.includes(s.device_id)) shifts.set(s.id, s);
    }
    if (!body.has_more) return { orders: [...orders.values()], shifts: [...shifts.values()] };
    cursor = body.cursor;
  }
  throw new Error('The mock never ended its pages.');
}

export interface ShiftReport {
  orders_closed: number;
  orders_cancelled: number;
  net_sales: number;
  tips: number;
  voids_count: number;
  voids_amount: number;
  by_method: { method: string; count: number; amount: number; tips: number }[];
  shift: ServerShift;
}

export async function shiftReport(page: Page, id: string): Promise<ShiftReport> {
  const answer = await page.request.get(`/v1/shifts/${id}`, { headers: OWNER });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as ShiftReport;
}

/**
 * The order the devices come back online in: `TAMAL_DRILL_ORDER=BCA` replays one, otherwise a
 * new random one each run (the test notes it, so a failure says which).
 */
export function reconnectOrder(names: string[]): string[] {
  const asked = process.env.TAMAL_DRILL_ORDER;
  if (asked !== undefined && asked !== '') return asked.split('');
  const left = [...names];
  const order: string[] = [];
  while (left.length > 0) order.push(...left.splice(Math.floor(Math.random() * left.length), 1));
  return order;
}
