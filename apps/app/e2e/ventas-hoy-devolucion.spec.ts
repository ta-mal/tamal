import { expect, type Page, test } from './base';
import { enter, floorDrawn, handOutPaid, openPay, pairByLink, tapDish, typePin } from './helpers';
import { listOrderIds } from './server-orders';
import { navigation } from './shell-helpers';
import { giveUp, OWNER, ownTeam } from './team';

/**
 * TM-2030 (proposed, recommended default; waiter loop r105): a dish refunded on a closed bill
 * comes off "Ventas de hoy" as it comes off the corte's "Venta neta (con IVA)". A manager of this
 * test's own team (Lupe) opens her own shift on her own tablet, sells 2 of a dish of the test's
 * own ($85.00 each) on a takeout, charges $170.00 in cash, gives one back, then reads Ventas de
 * hoy and closes the shift. Her row in "Por mesero" ($85.00) is the corte's Venta neta, and
 * "Vendido" with "Devoluciones" is the server's answer.
 *
 * The shared mock never resets and other workers sell at the same time, so the day's total is
 * checked against the answer the screen was given (read off the network); only Lupe's row and
 * her shift's corte are this test's alone. Her dish and Lupe are removed when it ends.
 */

const PESOS = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const money = (centavos: number) => PESOS.format(centavos / 100);
const suffix = () => Math.random().toString(36).slice(2, 7);

interface Row {
  key: string;
  net_sales: number;
  dish_refunds?: number | null;
}
interface Report {
  rows: Row[];
  total: Row;
}
const sold = (r: Row) => r.net_sales - (r.dish_refunds ?? 0);

async function dishOfOwn(page: Page, name: string): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 8500 },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

async function managerOfOwn(
  page: Page,
  scope: Record<string, string>,
  name: string,
  pin: string,
): Promise<string> {
  const places = await page.request.get('/v1/locations', { headers: OWNER });
  const [here] = ((await places.json()) as { items: { id: string }[] }).items;
  if (here === undefined) throw new Error('The demo has no location.');
  const made = await page.request.post('/v1/staff', {
    headers: { ...OWNER, ...scope },
    data: { display_name: name, role: 'manager', location_ids: [here.id], pin },
  });
  expect(made.status()).toBe(201);
  return ((await made.json()) as { id: string }).id;
}

/** The id of the closed bill the server holds with `dish` on it, or null while none. */
async function closedWith(page: Page, dish: string): Promise<string | null> {
  for (const id of (await listOrderIds(page.request, OWNER, 'status=closed')).reverse()) {
    const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
    const body = (await answer.json()) as { lines?: { name: string }[] };
    if ((body.lines ?? []).some((l) => l.name === dish)) return id;
  }
  return null;
}

const staffOnServer = async (page: Page): Promise<Report> => {
  const answer = await page.request.get('/v1/reports/sales?group_by=staff', { headers: OWNER });
  expect(answer.status()).toBe(200);
  return (await answer.json()) as Report;
};

test.describe('Ventas de hoy takes a refunded dish off, as the corte does (TM-2030)', () => {
  test('Lupe gives back one of two dishes: her row and the corte both say $85.00', async ({
    page,
    context,
  }) => {
    test.setTimeout(150_000);
    const scope = await ownTeam(context);
    const gringa = `Gringa ${suffix()}`;
    const lupe = `Lupe ${suffix()}`;
    const pin = String(4000 + Math.floor(Math.random() * 5000)).replace(/^(\d)\1{3}$/, '4071');
    const dish = await dishOfOwn(page, gringa);
    const me = await managerOfOwn(page, scope, lupe, pin);
    try {
      await pairByLink(page);
      await enter(page, lupe, pin);

      // her own shift on her own tablet
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByLabel('Fondo de caja').fill('100');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();

      // 2 Gringas on a takeout, $170.00 in cash
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      for (let i = 0; i < 2; i += 1) {
        await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(gringa);
        await tapDish(menu.getByRole('button', { name: new RegExp(gringa) }));
      }
      await expect(page.getByTestId('order-total')).toHaveText('$170.00');
      const head = page.locator('.pos-order-head .pos-folio');
      await expect(head).toHaveText(/\S/);
      const folio = ((await head.textContent()) ?? '').trim();
      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByRole('radio', { name: 'Efectivo' }).check();
      await pay.getByLabel('Recibido').fill('170');
      await pay.getByRole('button', { name: 'Cobrar $170.00' }).click();
      await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
      await page.getByRole('button', { name: 'Listo' }).click();
      // #1817: a take-out paid before the kitchen is done waits on "Para llevar" until Entregar
      await floorDrawn(page);
      await handOutPaid(page, folio);

      // the guest was charged one too many: Devolver un platillo, one Gringa, her own PIN. Her
      // bill by its id (other workers' closed bills share the list), once the server has it.
      const bill = { id: '' };
      await expect
        .poll(
          async () => {
            bill.id = (await closedWith(page, gringa)) ?? '';
            return bill.id;
          },
          { timeout: 30_000 },
        )
        .not.toBe('');
      await page
        .locator(`[data-testid="closed-checks"] .pos-card[data-order-id="${bill.id}"]`)
        .click();
      await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Devolver un platillo' }).click();
      const sheet = page.getByRole('dialog', { name: /^Devolver un platillo de / });
      await sheet.getByRole('button', { name: new RegExp(gringa) }).click();
      await expect(sheet.getByRole('radio', { name: '1', exact: true })).toBeChecked();
      await sheet.getByRole('radio', { name: 'Se cobró de más' }).click();
      await expect(sheet.getByTestId('refund-amount')).toHaveText(
        'Se devuelven $85.00 en efectivo',
      );
      const her = sheet.getByRole('radio', { name: lupe });
      if ((await her.count()) > 0) await her.click();
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, pin);
      await expect(page.getByTestId('refund-done')).toContainText('Entrega $85.00 del cajón.');
      await page.getByTestId('refund-listo').click();
      await expect(sheet).toHaveCount(0);

      // the tablet pushes the refund: wait until the server takes it off her row
      await expect
        .poll(
          async () => {
            const row = (await staffOnServer(page)).rows.find((r) => r.key === me);
            return row === undefined ? null : [row.net_sales, row.dish_refunds];
          },
          { timeout: 30_000 },
        )
        .toEqual([17000, 8500]);

      // Ventas de hoy: "Vendido" and "Devoluciones" are the answer's; her row is $85.00
      await page.getByRole('button', { name: 'Volver' }).first().click();
      const hourAnswer = page.waitForResponse(
        (r) => r.url().includes('/v1/reports/sales') && r.url().includes('group_by=hour'),
      );
      const staffAnswer = page.waitForResponse(
        (r) => r.url().includes('/v1/reports/sales') && r.url().includes('group_by=staff'),
      );
      await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
      const byHour = (await (await hourAnswer).json()) as Report;
      const byStaff = (await (await staffAnswer).json()) as Report;
      await expect(page.getByTestId('today-updated')).toBeVisible(); // settled: the answer is drawn
      expect(byHour.total.dish_refunds ?? 0).toBeGreaterThanOrEqual(8500);
      await expect(page.getByTestId('today-total')).toHaveText(money(sold(byHour.total)));
      await expect(page.getByTestId('today-refunds')).toHaveText(
        `Devoluciones −${money(byHour.total.dish_refunds ?? 0)}`,
      );
      const mine = byStaff.rows.find((r) => r.key === me);
      expect(mine === undefined ? null : sold(mine)).toBe(8500);
      const row = page.locator(`[data-staff-id="${me}"]`);
      await expect(row).toContainText(lupe);
      await expect(row).toContainText('$85.00');

      // the corte of her shift: Venta neta (con IVA) is her row
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
      // the shared mock holds other tests' open tables, and the close warns about them first (as
      // `own-shift.ts` `closeOwnShift` answers it)
      const anyway = page.getByRole('button', { name: 'Cerrar de todos modos' });
      await counting.or(anyway).first().waitFor();
      if (await anyway.isVisible()) await anyway.click();
      await expect(counting).toBeVisible();
      await counting.getByLabel('Cuántos $100.00').fill('1');
      await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      const paper = page.getByTestId('cash-ticket');
      await expect(paper).toContainText(/Devoluciones\s+-?−?\$85\.00/);
      await expect(paper).toContainText(/Venta neta \(con IVA\)\s+\$85\.00/);
    } finally {
      await page.request.delete(`/v1/menu/items/${dish}`, { headers: OWNER });
      await giveUp(page, scope, me);
    }
  });
});
