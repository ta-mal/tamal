import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from './base';
import { closeSheet, enter, leaveOrder, lockTablet, orderOpened } from './helpers';
import { navigation } from './shell-helpers';
import { add, makeDish, nextPull, type Shared, tablet, tile, unique } from './two-tablets';

/**
 * TM-2325 (proposed, "factura-unica", waiter loop r168): a factura asked on one tablet reads
 * "Factura pedida" on every tablet, and Caja lists each check once.
 *
 * Two tablets share a table only this test has. Ana (tablet A) sends a dish and asks a factura
 * from Cuenta. Beto (tablet B, a cashier), after his next pull, opens Cuenta on the same check:
 * it reads "Factura pedida", with no "Pide factura" and none of the guest's data. A tablet that
 * was offline asks again for the same check (sent straight to the mock, as its late request
 * would arrive): Marisol (manager) still finds one row for the table in "Facturas pendientes",
 * "Pedida 2 veces", and one "Hecha" clears the check. Fake RFC only. The mock is shared and never
 * reset: the table and the dish are this test's own, the dish leaves the menu after.
 */

const MANAGER = { Authorization: 'Bearer mock-manager' };
const OWNER = { Authorization: 'Bearer mock-owner' };
const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';
const RFC = 'TACO900101AB1';
const EMAIL = 'invitado.unica@taqueria.example';

interface Held {
  id: string;
  table_id: string | null;
  checks: { id: string }[];
  events: { kind: string; data: Record<string, unknown> }[];
}

/** The order the server holds on `table` (all pages of the pull), or null. */
async function heldOrder(page: Page, table: string): Promise<Held | null> {
  let found: Held | null = null;
  let cursor = '0';
  for (let pages = 0; pages < 1000; pages += 1) {
    const answer = await page.request.get(
      `/v1/pos/sync/pull?location_id=${LOCATION}&cursor=${cursor}&limit=500`,
    );
    const body = (await answer.json()) as {
      changes: { orders: Held[] };
      cursor: string;
      has_more: boolean;
    };
    for (const each of body.changes.orders) if (each.table_id === table) found = each;
    if (!body.has_more) return found;
    cursor = body.cursor;
  }
  throw new Error('The mock never ended its pages.');
}

/** The pending rows of this order in the manager's list (the shared mock holds others'). */
async function pendingOf(page: Page, orderId: string): Promise<{ repeat_ids: string[] }[]> {
  const answer = await page.request.get('/v1/factura-requests?limit=200', { headers: MANAGER });
  const body = (await answer.json()) as { items: { order_id: string; repeat_ids: string[] }[] };
  return body.items.filter((row) => row.order_id === orderId);
}

const cuenta = (page: Page) => page.getByRole('dialog', { name: 'Cuenta', exact: true });

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

/** Cuenta from the open order, once everything on it was sent. */
async function cuentaHere(page: Page): Promise<void> {
  await expect(ticket(page)).toContainText('Todo enviado');
  await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
  await expect(cuenta(page)).toBeVisible();
}

test.describe('one factura per check (TM-2325)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('tablet B reads "Factura pedida" after a pull; Caja lists the check once', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const own: Shared = { id: randomUUID(), label: `F${Math.random().toString(36).slice(2, 6)}` };
    const dish = unique('Gringa unica');
    const opened: BrowserContext[] = [];
    let itemId: string | null = null;
    try {
      itemId = await makeDish(page, dish, 8500);
      const anaPage = await tablet(browser, baseURL, own, opened);
      const betoPage = await tablet(browser, baseURL, own, opened, { name: 'Beto', pin: '2222' });

      // Ana sends the dish and asks a factura from Cuenta.
      await tile(anaPage, own.label).click();
      await orderOpened(anaPage);
      await add(anaPage, dish);
      await ticket(anaPage)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await cuentaHere(anaPage);
      await cuenta(anaPage).getByTestId('factura-ask').click();
      const form = anaPage.getByRole('dialog', { name: 'Datos para la factura' });
      await form.getByLabel('RFC', { exact: true }).fill(RFC);
      await form.getByLabel('Correo', { exact: true }).fill(EMAIL);
      await form.getByRole('button', { name: 'Guardar', exact: true }).click();
      await expect(form.getByTestId('factura-saved')).toBeVisible();
      await form.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
      await expect(cuenta(anaPage).getByTestId('factura-asked')).toHaveText('Factura pedida');

      // The server holds the bare fact (no data of the guest) and the request.
      let held: Held | null = null;
      await expect
        .poll(
          async () => {
            held = await heldOrder(anaPage, own.id);
            return held?.events.filter((e) => e.kind === 'factura_requested').length ?? 0;
          },
          { timeout: 30_000 },
        )
        .toBe(1);
      const order = held as Held | null;
      if (order === null) throw new Error('The order never reached the mock.');
      const checkId = order.checks[0]?.id ?? null;
      expect(JSON.stringify(order)).not.toContain(RFC);
      await expect.poll(async () => (await pendingOf(anaPage, order.id)).length).toBe(1);

      // Beto, on tablet B, after his next pull: "Factura pedida", no "Pide factura" button.
      await nextPull(betoPage);
      await expect(tile(betoPage, own.label)).toContainText('$85.00');
      await tile(betoPage, own.label).click();
      await orderOpened(betoPage);
      await cuentaHere(betoPage);
      await expect(cuenta(betoPage).getByTestId('factura-asked')).toHaveText('Factura pedida');
      await expect(cuenta(betoPage).getByTestId('factura-ask')).toHaveCount(0);
      // only the quieter "Pedir de nuevo", should the data need taking again
      await expect(cuenta(betoPage).getByTestId('factura-ask-again')).toBeVisible();
      expect(await betoPage.content()).not.toContain(RFC);

      // A tablet that was offline asks for the same check too: its request arrives late.
      const late = await anaPage.request.put(`/v1/pos/factura-requests/${randomUUID()}`, {
        data: {
          order_id: order.id,
          check_id: checkId,
          rfc: RFC,
          email: EMAIL,
          requested_at: new Date().toISOString(),
          requested_by: '00000000-0000-0000-0000-000000000000',
        },
      });
      expect(late.ok()).toBe(true);
      await expect
        .poll(async () => (await pendingOf(anaPage, order.id)).map((r) => r.repeat_ids.length))
        .toEqual([1]);

      // Marisol, on tablet A: one row for the check, "Pedida 2 veces"; one Hecha clears it.
      await closeSheet(cuenta(anaPage));
      await leaveOrder(anaPage);
      await lockTablet(anaPage);
      await enter(anaPage, 'Marisol', '1111');
      await navigation(anaPage).getByRole('button', { name: 'Caja' }).click();
      const rows = anaPage.getByTestId('facturas-row');
      await expect(rows).toBeVisible({ timeout: 30_000 });
      await rows.click();
      const list = anaPage.getByRole('dialog', { name: 'Facturas pendientes' });
      const mine = list.getByTestId('factura-item').filter({ hasText: `Mesa ${own.label} ·` });
      await expect(mine).toHaveCount(1);
      await expect(mine.getByTestId('factura-repeated')).toHaveText('Pedida 2 veces');
      await expect(mine.getByTestId('factura-differs')).toHaveCount(0);
      await mine.getByRole('button', { name: 'Hecha', exact: true }).click();
      await expect(mine).toHaveCount(0);
      await expect.poll(async () => (await pendingOf(anaPage, order.id)).length).toBe(0);
    } finally {
      if (itemId !== null) {
        await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
      }
      for (const context of opened) await context.close();
    }
  });
});
