import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  handOutPaid,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { listOrderIds } from './server-orders';
import { navigation } from './shell-helpers';

/**
 * #1679 (proposed, recommended default "devolver-platillo"): "Devolver un platillo" on a closed
 * bill, against the mock API. A takeout of two Coca-Colas ($30.00 each) and two plates ($45.00
 * each), $150.00 in all, paid in two parts: card $75.00 with a $7.50 tip, then cash $75.00. The
 * cashier (Beto, PIN 2222) refunds one Coca-Cola from the card with a manager's PIN (Marisol,
 * 1111) in about 5 taps: the bill stays closed, lists the refund under its payment, and says what
 * to do with the terminal or the drawer; Caja still shows no drawer figure (#1666). Every test
 * makes its own dishes and tablet; what it sells stays on the tablet (`keepSalesOnTablet`) and
 * its dishes are archived by the run's janitor.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const closedChecks = (page: Page) => page.getByTestId('closed-checks');
const refundSheet = (page: Page) => page.getByRole('dialog', { name: /^Devolver un platillo de / });

/** Taps that are not PIN digits: the count the design's "about 5" is checked against. */
function counted(page: Page): { tap: (target: Locator) => Promise<void>; taps: () => number } {
  let n = 0;
  return {
    tap: async (target) => {
      await target.click();
      n += 1;
      // let the screen settle before the next tap
      await expect(page.locator('dialog[open], .pos-closed-account').first()).toBeVisible();
    },
    taps: () => n,
  };
}

/**
 * A closed takeout of two Coca-Colas and two plates, paid card $75.00 + $7.50 tip, then cash
 * $75.00; the cashier is on its closed account. Gives the Coca-Cola's name.
 */
async function closedSplitBill(page: Page, keepSales = true): Promise<string> {
  const coca = unique('Coca-Cola');
  const plato = unique('Plato');
  await makeDish(page, coca, 3000);
  await makeDish(page, plato, 4500);
  await plugPrinter(page);
  if (keepSales) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  for (const name of [coca, coca, plato, plato]) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await expect(page.getByTestId('order-total')).toHaveText('$150.00');
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Monto a cobrar').fill('75');
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByRole('button', { name: 'Otra', exact: true }).click();
  await pay.getByLabel('Monto de la propina').fill('7.5');
  await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await pay.getByRole('button', { name: 'Cobrar $82.50' }).click();
  await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $75.00');
  await page.getByRole('button', { name: 'Cobrar el resto' }).click();
  await pay.getByRole('radio', { name: 'Efectivo' }).check();
  await pay.getByLabel('Recibido').fill('75');
  await pay.getByRole('button', { name: 'Cobrar $75.00' }).click();
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar (which
  // also keeps a pushed one off other tests' floors).
  await floorDrawn(page);
  await handOutPaid(page, folio);
  await closedChecks(page).locator('.pos-card').first().click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
  return coca;
}

test.describe('give back a dish of a closed bill (#1679)', () => {
  test('one Coca-Cola from the card: about 5 taps and a PIN, the bill stays closed and lists it', async ({
    page,
  }) => {
    const coca = await closedSplitBill(page);
    const { tap, taps } = counted(page);

    await tap(page.getByRole('button', { name: 'Devolver un platillo' }));
    const sheet = refundSheet(page);
    await expect(sheet).toBeVisible();
    // Nothing chosen yet: the keys do nothing.
    await expect(sheet.locator('.pin-key').first()).toBeDisabled();
    await tap(sheet.getByRole('button', { name: new RegExp(coca) }));
    // two are left: "¿Cuántos?" is there, one is chosen
    await expect(sheet.getByRole('radio', { name: '1', exact: true })).toBeChecked();
    await tap(sheet.getByRole('radio', { name: 'No llegó a la mesa' }));
    // the card is preselected: the amount says where the money goes
    await expect(sheet.getByTestId('refund-amount')).toHaveText('Se devuelven $30.00 a la tarjeta');
    await expect(
      sheet.getByRole('button', { name: /Devolver también la propina \(\$7\.50\)/ }),
    ).toHaveAttribute('aria-pressed', 'false');
    const marisol = sheet.getByRole('radio', { name: 'Marisol' });
    if ((await marisol.count()) > 0) await tap(marisol);
    await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
    await typePin(page, '1111');

    const done = page.getByTestId('refund-done');
    await expect(done).toContainText(
      'Devuelve $30.00 en la terminal de tarjeta. Aquí solo se anota.',
    );
    await tap(page.getByTestId('refund-listo'));
    expect(taps()).toBeLessThanOrEqual(6);
    await expect(sheet).toHaveCount(0);

    // still closed, and the refund is listed under the card payment
    await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
    await expect(page.getByTestId('closed-total')).toHaveText('$150.00');
    await expect(page.getByTestId('payment-refund')).toHaveText(
      new RegExp(`^Devuelto \\$30\\.00 de Tarjeta · 1 ${coca}$`),
    );
  });

  // #1689 (proposed): the manager's proof signs the refund's money and dishes; the server checks
  // it as the tablet made it. A takeout: it takes no table of the shared mock.
  test('the refund reaches the server with a proof of its money, not flagged and not marked', async ({
    page,
  }) => {
    const coca = await closedSplitBill(page, false);
    await page.getByRole('button', { name: 'Devolver un platillo' }).click();
    const sheet = refundSheet(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: new RegExp(coca) }).click();
    await expect(sheet.getByRole('radio', { name: '1', exact: true })).toBeChecked();
    await sheet.getByRole('radio', { name: 'No llegó a la mesa' }).click();
    await expect(sheet.getByTestId('refund-amount')).toHaveText('Se devuelven $30.00 a la tarjeta');
    const marisol = sheet.getByRole('radio', { name: 'Marisol' });
    if ((await marisol.count()) > 0) await marisol.click();
    await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
    await typePin(page, '1111');
    await expect(page.getByTestId('refund-done')).toContainText('Devuelve $30.00');
    await page.getByTestId('refund-listo').click();
    await expect(sheet).toHaveCount(0);

    // The sync engine pushes at its next cycle (every 5 s).
    await expect
      .poll(
        async () => {
          for (const id of (await listOrderIds(page.request, OWNER, 'status=closed')).reverse()) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const body = (await answer.json()) as {
              flags?: string[];
              lines?: { name: string }[];
              events?: { kind: string; unproven?: boolean; data?: { amount?: number } }[];
            };
            if (!(body.lines ?? []).some((l) => l.name === coca)) continue;
            const refund = (body.events ?? []).find((e) => e.kind === 'dish_refunded');
            if (refund === undefined) return null;
            return {
              amount: refund.data?.amount,
              unproven: refund.unproven ?? false,
              // The dishes made through the API are not in the mock's menu check (unrelated here).
              flags: (body.flags ?? []).filter((f) => f !== 'unknown_menu_item'),
            };
          }
          return null;
        },
        { timeout: 30_000 },
      )
      .toEqual({ amount: 3000, unproven: false, flags: [] });
  });

  test('from the cash payment: the panel says to hand the money out of the drawer', async ({
    page,
  }) => {
    const coca = await closedSplitBill(page);
    await page.getByRole('button', { name: 'Devolver un platillo' }).click();
    const sheet = refundSheet(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: new RegExp(coca) }).click();
    await sheet.getByRole('radio', { name: 'Se cobró de más' }).click();
    // two payments: the card is preselected, a tap on the cash one changes it
    await expect(sheet.getByRole('radio', { name: /^Tarjeta/ })).toBeChecked();
    await sheet.getByRole('radio', { name: /^Efectivo/ }).click();
    await expect(sheet.getByTestId('refund-amount')).toHaveText('Se devuelven $30.00 en efectivo');
    // the cash payment has no tip to give back
    await expect(sheet.getByTestId('refund-tip')).toHaveCount(0);
    const marisol = sheet.getByRole('radio', { name: 'Marisol' });
    if ((await marisol.count()) > 0) await marisol.click();
    await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
    await typePin(page, '1111');
    await expect(page.getByTestId('refund-done')).toContainText('Entrega $30.00 del cajón.');
    await page.getByTestId('refund-listo').click();
    await expect(page.getByTestId('payment-refund')).toHaveText(
      new RegExp(`^Devuelto \\$30\\.00 de Efectivo · 1 ${coca}$`),
    );
  });

  test('the tip too: $37.50 on the card, and a cashier’s Caja still shows no drawer figure', async ({
    page,
  }) => {
    const coca = await closedSplitBill(page);
    await page.getByRole('button', { name: 'Devolver un platillo' }).click();
    const sheet = refundSheet(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: new RegExp(coca) }).click();
    await sheet.getByRole('radio', { name: 'Problema de calidad' }).click();
    await sheet.getByTestId('refund-tip').click();
    await expect(sheet.getByTestId('refund-tip')).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet.getByTestId('refund-amount')).toHaveText('Se devuelven $37.50 a la tarjeta');
    const marisol = sheet.getByRole('radio', { name: 'Marisol' });
    if ((await marisol.count()) > 0) await marisol.click();
    await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
    await typePin(page, '1111');
    await expect(page.getByTestId('refund-done')).toContainText(
      'Devuelve $37.50 en la terminal de tarjeta. Aquí solo se anota.',
    );
    await page.getByTestId('refund-listo').click();
    await expect(page.getByTestId('payment-refund')).toContainText('propina $7.50');

    // Caja: the refund took cash out of a drawer the cashier counts blind
    await page.getByRole('button', { name: 'Volver' }).first().click();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByTestId('cash-now')).toHaveCount(0);
    await expect(page.locator('.cash')).not.toContainText('Efectivo en caja ahora');
  });
});
