import { randomUUID } from 'node:crypto';
import {
  acceptCloseReason,
  acceptOpenTablesAsk,
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from './base';
import { enter, openPay, pairByLink, tapDish } from './helpers';
import { makeDishes, unique } from './r6-helpers';
import { listOrderIds } from './server-orders';
import { navigation, openPlace } from './shell-helpers';

/**
 * TM-2151 (waiter loop r130): two tablets charge the same bill. Marisol (manager) charges it in
 * cash; Beto (cashier, no `pos.void` nor `pos.reopen`), whose sheet still read "Por cobrar" because
 * his tablet had no network, charges it too. Once his tablet syncs it says Marisol already charged
 * it and his payment is extra, over his Cobrado sheet, and "Deshacer mi cobro" takes his own
 * payment back (by id, no PIN, within today's window) and closes the bill again. The server keeps
 * both payments, his reversed, and his drawer's corte expects only its float. The mock is shared:
 * the two tablets share a table that exists only for this test, and each opens and closes a drawer
 * of its own (TM-2016).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
interface Shared {
  id: string;
  label: string;
}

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

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

const opened: BrowserContext[] = [];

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
  await shareTable(context, own);
  const page = await context.newPage();
  await acceptOpenTablesAsk(page); // #1822: other tests' tables are open on the mock
  await acceptCloseReason(page); // #1998: a count that differs asks why first
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await expect(tile(page, own.label)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** A drawer of this tablet's own (float $50.00), so no other test's drawer takes this cash. */
async function openOwnShift(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill('50');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
}

/**
 * Closes that drawer counting one $50.00 bill, and gives what its corte expected. From wherever
 * the tablet is: Alertas is on the office side since TM-2054, so Caja is across from it.
 */
async function closeOwnShift(page: Page): Promise<string> {
  await openPlace(page, 'Caja');
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  await count.getByLabel('Cuántos $50.00').fill('1');
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  // #1998: an assertion, not a read, so the "Diferencia en el cajón" handler passes that step first
  await expect(page.getByTestId('result-expected')).toBeVisible();
  const expected = (await page.getByTestId('result-expected').textContent()) ?? '';
  // The close is on the server only when the recount button comes on (#1019).
  await expect(page.getByRole('button', { name: 'Volver a contar el cajón' })).toBeEnabled({
    timeout: 40_000,
  });
  return expected;
}

/** Charges the open Cobrar sheet in cash, exact. */
async function chargeExact(page: Page): Promise<void> {
  const pay = sheet(page);
  await expect(pay).toContainText('Por cobrar $45.00');
  await pay.getByLabel('Recibido').fill('45');
  await pay.getByRole('button', { name: 'Cobrar $45.00' }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
}

/**
 * "Listo" on the Cobrado sheet once its receipt note settled: the centred sheet moves when the
 * note changes, and a tap while it moves can land beside the button (#1172).
 */
async function leaveClosed(page: Page): Promise<void> {
  const notice = page.getByTestId('closed-notice');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(sheet(page)).toHaveCount(0);
}

test.describe('a bill charged on two tablets (TM-2151)', () => {
  test.setTimeout(180_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('the second payer is told and takes her own payment back in one tap', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const dishName = unique('Gringa');
    await makeDishes(page, [dishName]);
    const beto = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    const marisol = await tablet(browser, baseURL, own, { name: 'Marisol', pin: '1111' });
    await openOwnShift(beto);
    await openOwnShift(marisol);

    await tile(beto, own.label).click();
    await beto.getByRole('button', { name: '2 personas' }).click();
    await menu(beto).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dishName);
    await tapDish(menu(beto).getByRole('button', { name: new RegExp(dishName) }));
    await expect(beto.getByTestId('order-total')).toHaveText('$45.00');
    await expect(tile(marisol, own.label)).toContainText('$45.00', { timeout: 30_000 });

    // Both open Cobrar on the same $45.00; Beto's tablet then loses the network.
    await openPay(beto, beto.getByRole('button', { name: /^Cobrar/ }));
    await expect(sheet(beto)).toContainText('Por cobrar $45.00');
    await tile(marisol, own.label).click();
    await openPay(marisol, marisol.getByRole('button', { name: /^Cobrar/ }));
    await beto.context().setOffline(true);
    await chargeExact(marisol);
    await leaveClosed(marisol);
    // His sheet still says "Por cobrar": the sale completes offline, never blocked.
    await chargeExact(beto);
    await beto.context().setOffline(false);

    // TODO: #2163 take the real 10 s cash window out of the race (page.clock or a card payment),
    // and see the Alertas line on Marisol's tablet before the undo.
    // Over his Cobrado sheet: a cashier, with no pos.void nor pos.reopen, undoes with no PIN.
    const notice = beto.getByTestId('double-charge');
    await expect(notice).toContainText(`Mesa ${own.label}: cobrada dos veces`, { timeout: 8_000 });
    await expect(beto.getByTestId('double-charge-body')).toHaveText(
      /^Esta cuenta ya la cobró Marisol a las \d{1,2}:\d{2}\. Tu cobro de \$45\.00 sobra\.$/,
    );
    await expect(notice).toContainText('Si recibiste el efectivo, devuélveselo al cliente.');
    await beto.getByTestId('double-charge-undo').click();
    await expect(beto.getByTestId('double-charge-done')).toHaveText(
      `Mesa ${own.label}: tu cobro de $45.00 se deshizo. Devuélvele el efectivo al cliente.`,
    );

    // The server keeps both payments, his reversed by him with no PIN, and the bill closed, paid once.
    await expect
      .poll(
        async () => {
          for (const id of await listOrderIds(page.request, OWNER, 'status=closed')) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const order = (await answer.json()) as {
              status?: string;
              flags?: string[];
              lines?: { name: string }[];
              totals?: { paid: number; due: number };
              payments?: { amount: number; reversal: { reason_code: string } | null }[];
            };
            if ((order.lines ?? []).some((line) => line.name === dishName)) {
              return {
                status: order.status,
                // A dish made by the test is `unknown_menu_item` on the mock (offline-drill-rig.ts).
                flags: (order.flags ?? []).filter((f) => f !== 'unknown_menu_item'),
                paid: order.totals?.paid,
                due: order.totals?.due,
                reversals: (order.payments ?? []).map((p) => p.reversal?.reason_code ?? null),
              };
            }
          }
          return null;
        },
        { timeout: 30_000, intervals: [1000] },
      )
      .toEqual({
        status: 'closed',
        flags: [],
        paid: 4500,
        due: 0,
        reversals: expect.arrayContaining([null, 'undo_charge']) as unknown,
      });

    // Nothing is left to resolve: no "Cobros dobles" in the manager's Alertas or in Caja.
    await leaveClosed(beto);
    // Alertas is on the office side of the navigation, or in "Más" (TM-2054).
    await openPlace(marisol, 'Alertas');
    await expect(marisol.getByRole('heading', { name: 'Alertas', exact: true })).toBeVisible();
    // (the mock is shared: only this test's table is looked for)
    await expect(
      marisol.getByText(`Mesa ${own.label} cobrada dos veces`, { exact: false }),
    ).toHaveCount(0);
    // His drawer expects its float only; Marisol's, her float and the one payment.
    expect(await closeOwnShift(beto)).toBe('$50.00');
    await expect(beto.getByTestId('double-corte')).toHaveCount(0);
    expect(await closeOwnShift(marisol)).toBe('$95.00');
  });
});
