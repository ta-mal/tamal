import { randomUUID } from 'node:crypto';
import type { Browser, Request } from '@playwright/test';
import { enter, giveOwnTable, pairByLink, tapDish } from './helpers';
import { menu, OWNER, shot, ticket, unique } from './r6-helpers';
import { type BrowserContext, expect, type Page, SCOPE_HEADER, test } from './scoped';

/**
 * #1837 (proposed, recommended default "ultima-llamada", waiter loop r54): the kitchen's last
 * call and close. The cook (Chuy) taps "Última llamada" on Cocina (1 tap): the waiter's Mesas
 * shows the amber bar at its next pull. "Cerrar cocina": the bar turns red. A Barra drink still
 * goes with no PIN; a kitchen dish opens "La cocina cerró" and goes with a manager's PIN
 * (Marisol), and the server holds the dish let through (no `kitchen_closed_sent`). "Reabrir
 * cocina": the bar is gone.
 *
 * The kitchen of the shared mock is kept per `X-Mock-Scope` (`./scoped`), so the closed kitchen
 * is this test's alone: both tablets send this test's scope on every call, the kitchen's change,
 * the push and the pull included (checked below). Its own table and dishes; the sale reaches the
 * mock (that is what is checked), on a table no other test has.
 */

const made: string[] = [];
const opened: BrowserContext[] = [];
let cook: Page | null = null;

/** Every call to the POS sync and the kitchen, with the scope header it carried. */
interface Seen {
  path: string;
  scope: string | undefined;
  body: string | null;
}

function watch(page: Page, seen: Seen[]): void {
  page.on('request', (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (!['/v1/pos/kitchen', '/v1/pos/sync/pull', '/v1/pos/sync/push'].includes(path)) return;
    void request.allHeaders().then((headers) => {
      seen.push({ path, scope: headers[SCOPE_HEADER], body: request.postData() });
    });
  });
}

/** A printer that answers at once: the send goes back to Mesas, as on a real tablet. */
async function quickPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** A dish of the first category at the station of `kind`; archived when the test ends. */
async function dishAt(page: Page, name: string, kind: 'kitchen' | 'bar'): Promise<void> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; kind: string }[] }).items;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const station = list.find((s) => s.kind === kind);
  if (category === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 9000, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

/** The kitchen's wall tablet, its own device, Chuy (`pos.sold_out`) on Cocina, in this scope. */
async function kitchenTablet(
  browser: Browser,
  baseURL: string | undefined,
  scope: string,
  seen: Seen[],
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
    extraHTTPHeaders: { [SCOPE_HEADER]: scope },
  });
  opened.push(context);
  const page = await context.newPage();
  watch(page, seen);
  await pairByLink(page);
  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  return page;
}

const floor = (page: Page) => page.getByRole('region', { name: 'Mesas', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });

async function openTable(page: Page, label: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
}

async function addAndSend(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(ticket(page).locator('.pos-tline', { hasText: name })).toBeVisible();
  const send = ticket(page).getByRole('button', { name: /^Enviar/ });
  await expect(send).toContainText('(1)');
  await send.click();
}

test.describe('the kitchen’s last call and close (#1837)', () => {
  test.setTimeout(180_000);
  test.afterEach(async ({ request }) => {
    // The kitchen is this test's scope's alone; still, a test that stopped half way reopens it.
    const reopen = cook?.getByTestId('cocina-close-banner').getByRole('button', {
      name: 'Reabrir cocina',
    });
    if (reopen !== undefined && (await reopen.isVisible().catch(() => false))) {
      await reopen.click().catch(() => undefined);
      await expect(cook?.getByTestId('cocina-close-banner') ?? reopen)
        .toHaveCount(0, { timeout: 10_000 })
        .catch(() => undefined);
    }
    cook = null;
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('last call, close, a drink with no PIN, a dish with the manager’s PIN, reopen', async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // One scope for both tablets: this test's kitchen.
    const scope = randomUUID();
    await page.context().setExtraHTTPHeaders({ [SCOPE_HEADER]: scope });
    const seen: Seen[] = [];
    watch(page, seen);
    const dish = unique('Pozole');
    const drink = unique('Michelada');
    await dishAt(page, dish, 'kitchen');
    await dishAt(page, drink, 'bar');

    // The waiter: her own table, a printer that answers, on Mesas. No bar while open.
    const label = await giveOwnTable(page);
    await quickPrinter(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await expect(floor(page)).toBeVisible();
    await expect(page.getByTestId('kitchen-bar')).toHaveCount(0);

    // The cook: 1 tap on "Última llamada".
    cook = await kitchenTablet(browser, baseURL, scope, seen);
    const chip = cook.getByTestId('cocina-last-call-chip');
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(cook.getByTestId('cocina-last-call-done')).toContainText(
      /^Última llamada: la cocina cierra a las? \d{1,2}:\d{2}\.Deshacer$/,
    );
    const banner = cook.getByTestId('cocina-close-banner');
    await expect(banner).toHaveAttribute('data-tone', 'last_call');
    await expect(banner).toContainText(/Última llamada · cocina cierra \d{1,2}:\d{2}/);
    await expect(chip).toHaveCount(0);
    await shot(cook, '1837-cocina-last-call');

    // Every tablet's Mesas, at its next pull: the amber bar, 0 taps.
    const bar = page.getByTestId('kitchen-bar');
    await expect(bar).toHaveAttribute('data-tone', 'last_call', { timeout: 30_000 });
    await expect(bar).toHaveText(/^Última llamada · cocina cierra \d{1,2}:\d{2}$/);
    await shot(page, '1837-mesas-last-call');

    // "Cerrar cocina": 1 tap, then the red bar everywhere.
    await expect(cook.getByTestId('cocina-last-call-done')).toHaveCount(0, { timeout: 15_000 });
    await banner.getByRole('button', { name: 'Cerrar cocina' }).click();
    await expect(banner).toHaveAttribute('data-tone', 'closed');
    await expect(banner).toContainText('Cocina cerrada');
    await expect(banner.getByRole('button', { name: 'Cerrar cocina' })).toHaveCount(0);
    await expect(bar).toHaveAttribute('data-tone', 'closed', { timeout: 30_000 });
    await expect(bar).toHaveText('Cocina cerrada');
    // The first row of the floor, above the filters.
    const [barBox, filtersBox] = await Promise.all([
      bar.boundingBox(),
      page.locator('.pos-floor-filters').boundingBox(),
    ]);
    expect(barBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(filtersBox?.y ?? 0);
    await shot(page, '1837-mesas-closed');

    // A Barra drink goes as before: Enviar, no sheet, back on Mesas.
    await openTable(page, label);
    await addAndSend(page, drink);
    await expect(floor(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('kitchen-closed-send')).toHaveCount(0);

    // A kitchen dish: Enviar asks; "Pedir PIN de gerente", Marisol's PIN, and it goes.
    await openTable(page, label);
    let taps = 0;
    await addAndSend(page, dish);
    taps += 1;
    const asks = page.getByTestId('kitchen-closed-send');
    await expect(asks).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'La cocina cerró' })).toBeVisible();
    await expect(asks).toContainText('Estos platillos necesitan el PIN de un gerente para salir:');
    await expect(page.getByTestId('kitchen-closed-dishes')).toContainText(dish);
    await expect(asks.getByRole('button', { name: /^Enviar solo barra/ })).toHaveCount(0);
    await shot(page, '1837-enviar-closed');
    await asks.getByRole('button', { name: 'Pedir PIN de gerente' }).click();
    taps += 1;
    const pad = page.getByRole('dialog', { name: 'PIN de gerente para enviar a cocina' });
    await expect(pad).toBeVisible();
    for (const digit of '1111') {
      await pad.locator('.pin-key', { hasText: new RegExp(`^${digit}$`) }).click();
    }
    expect(taps).toBe(2); // plus the 4 digits
    await expect(floor(page)).toBeVisible({ timeout: 30_000 });

    // The server holds the dish as sent, let through by Marisol's PIN: no flag.
    let orderId = '';
    await expect
      .poll(
        () => {
          const push = seen.find(
            (s) => s.path === '/v1/pos/sync/push' && s.body?.includes('kitchen_closed_allowed'),
          );
          const body = JSON.parse(push?.body ?? '{}') as {
            orders?: { id: string; events?: { kind: string }[] }[];
          };
          orderId =
            body.orders?.find((o) => o.events?.some((e) => e.kind === 'kitchen_closed_allowed'))
              ?.id ?? '';
          return orderId;
        },
        { timeout: 30_000 },
      )
      .not.toBe('');
    await expect
      .poll(
        async () => {
          const answer = await page.request.get(`/v1/orders/${orderId}`, { headers: OWNER });
          if (!answer.ok()) return 'missing';
          const order = (await answer.json()) as {
            flags?: string[];
            lines?: { name: string; sent_at?: string | null }[];
            events?: { kind: string; unproven?: boolean }[];
          };
          const sent = order.lines?.some((l) => l.name === dish && l.sent_at != null) ?? false;
          const allowed =
            order.events?.some((e) => e.kind === 'kitchen_closed_allowed' && e.unproven !== true) ??
            false;
          const flagged = order.flags?.includes('kitchen_closed_sent') ?? false;
          return `${String(sent)}/${String(allowed)}/${String(flagged)}`;
        },
        { timeout: 30_000 },
      )
      .toBe('true/true/false');

    // "Reabrir cocina": 1 tap; the bar goes from every Mesas.
    await banner.getByRole('button', { name: 'Reabrir cocina' }).click();
    await expect(banner).toHaveCount(0);
    await expect(cook.getByTestId('cocina-last-call-chip')).toBeVisible();
    await expect(bar).toHaveCount(0, { timeout: 30_000 });

    // Both tablets sent this test's scope on the kitchen's changes, the push and the pull.
    for (const path of ['/v1/pos/kitchen', '/v1/pos/sync/push', '/v1/pos/sync/pull']) {
      const calls = seen.filter((s) => s.path === path);
      expect(calls.length, path).toBeGreaterThan(0);
      expect(
        calls.every((s) => s.scope === scope),
        path,
      ).toBe(true);
    }
  });
});
