import { expect, type Page, test } from './base';
import { enter, giveOwnTable, pairByLink, syncSettled, tapDish } from './helpers';
import {
  addWaiter,
  giveUp,
  makeDish,
  OWNER,
  ownTeam,
  person,
  plugPrinter,
  pushResults,
} from './team';

/**
 * #1768 (follow-up of #1764 "personal-al-momento"; proposed, recommended default): a person given
 * up in Personal while signed in on a tablet is signed out there at the next sync (seconds), with
 * "Tu acceso cambió. Pide a un gerente que te ayude.", back on "¿Quién eres?". What they recorded
 * before stays on the tablet and goes up as usual; the server stores it and flags it, never
 * refuses it. The test has its own team (`X-Mock-Scope`), table and dish, and gives up the person
 * and deletes the dish it added.
 */

const NOTICE = 'Tu acceso cambió. Pide a un gerente que te ayude.';
const PUSH = '/v1/pos/sync/push';

/**
 * While `window.tamalHoldPush` is true the page's own `fetch` answers every push with a failure
 * of the server's own (500, `Retry-After: 0`), so the sales wait on the tablet and the pulls go on
 * (a 503 or a network failure would end each cycle before its pull). The request never leaves the
 * page (`keepSalesOnTablet` in helpers.ts says why a route cannot hold it in Firefox).
 */
async function holdablePushes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { tamalHoldPush?: boolean };
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      // A literal: the init script runs in the page and cannot see this module's constants.
      const isPush = new URL(url, window.location.href).pathname === '/v1/pos/sync/push';
      if (w.tamalHoldPush !== true || !isPush) return send(input, init);
      const error = { code: 'internal', message: 'e2e', message_es: 'e2e', details: [] };
      return Promise.resolve(
        new Response(JSON.stringify({ error }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
        }),
      );
    };
  });
}

const holdPushes = (page: Page, hold: boolean) =>
  page.evaluate((on) => {
    (window as unknown as { tamalHoldPush?: boolean }).tamalHoldPush = on;
  }, hold);

/** A push of the tablet that carries at least one order. */
function carriesOrders(body: unknown): boolean {
  const orders = (body as { orders?: unknown[] } | null)?.orders;
  return Array.isArray(orders) && orders.length > 0;
}

test.describe('a person given up while signed in is signed out at the next sync (#1768)', () => {
  test('Rosa is given up while she works: the tablet signs her out within seconds, and her sale goes up kept and flagged', async ({
    page,
    context,
  }) => {
    const scope = await ownTeam(context);
    const table = await giveOwnTable(page);
    const dish = await makeDish(page);
    await plugPrinter(page);
    await holdablePushes(page);
    const rosa = await addWaiter(page, scope, 'Rosa', '6061');
    let given = false;
    try {
      await pairByLink(page);
      await enter(page, 'Rosa', '6061');
      await expect(syncSettled(page)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('Sincronizando…')).toHaveCount(0);

      // From here what Rosa sells waits on the tablet: every push fails, the pulls go on.
      await holdPushes(page, true);
      await page
        .locator('.pos-table', {
          has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
        })
        .click();
      await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
      const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
      await expect(ticket.locator('.pos-tline-main', { hasText: dish.name })).toBeVisible();
      await ticket.getByRole('button', { name: 'Enviar (1)' }).click();
      await expect(page.getByTestId('sent-toast')).toContainText('enviado a Cocina');

      // Laura gives Rosa up in Personal while Rosa still has her table open.
      await giveUp(page, scope, rosa);
      given = true;
      const givenAt = Date.now();
      await expect(page.getByText(NOTICE)).toBeVisible({ timeout: 10_000 });
      expect(Date.now() - givenAt).toBeLessThan(10_000);
      await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
      await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toHaveCount(0);
      await expect(person(page, 'Rosa')).toHaveCount(0);
      await expect(person(page, 'Ana')).toBeVisible();

      // The sale she sent before stays on the tablet and goes up once the push gets through:
      // the server keeps it and flags it for a manager, never refuses it.
      const pushed = page.waitForResponse(
        (r) => new URL(r.url()).pathname === PUSH && carriesOrders(r.request().postDataJSON()),
        { timeout: 30_000 },
      );
      await holdPushes(page, false);
      const response = await pushed;
      expect(response.ok()).toBe(true);
      const orders = (await pushResults(response)).filter((r) => r.entity === 'order');
      expect(orders.length).toBeGreaterThan(0);
      for (const order of orders) {
        expect(order.outcome).toBe('applied');
        expect(order.flags ?? []).toContain('unknown_staff');
      }
    } finally {
      await holdPushes(page, false).catch(() => undefined);
      if (!given) await giveUp(page, scope, rosa);
      await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
    }
  });
});
