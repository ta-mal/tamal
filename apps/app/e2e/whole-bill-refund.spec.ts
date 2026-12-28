import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  closedCheck,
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

/**
 * #1851 (proposed, recommended default "devolver-toda", waiter loop r57): "Devolver toda la cuenta"
 * on a closed bill, against the mock API. Round 57: 2 Cerveza Corona ($45.00) and a Gringa ($85.00),
 * $175.00, paid by card with a $26.25 tip. The floor manager gives all of it back with one reason
 * and one PIN (Marisol, 1111) in about 8 taps: the sheet says "Tarjeta: devolver $201.25 en la
 * terminal", the bill reads "Total actual $0.00" and "Cuenta devuelta por completo", and offers no
 * "Reabrir cuenta". Each test makes its own dishes and tablet (takeouts: no table of the shared
 * mock); its dishes are archived by the run's janitor.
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
const wholeSheet = (page: Page) =>
  page.getByRole('dialog', { name: /^Devolver toda la cuenta de / });

/** Taps that are not PIN digits: the count the design's "about 8" is checked against. */
function counted(page: Page): { tap: (target: Locator) => Promise<void>; taps: () => number } {
  let n = 0;
  return {
    tap: async (target) => {
      await target.click();
      n += 1;
      await expect(page.locator('dialog[open], .pos-closed-account').first()).toBeVisible();
    },
    taps: () => n,
  };
}

/**
 * A closed takeout of 2 Coronas and a Gringa ($175.00): all by card with a $26.25 tip, or (split)
 * $100.00 in cash then $75.00 by card with an $11.25 tip; the cashier is on its closed account.
 * Gives the dishes' names.
 */
async function closedBill(
  page: Page,
  { split = false, keepSales = true }: { split?: boolean; keepSales?: boolean } = {},
): Promise<{ corona: string; gringa: string }> {
  const corona = unique('Cerveza Corona');
  const gringa = unique('Gringa');
  await makeDish(page, corona, 4500);
  await makeDish(page, gringa, 8500);
  await plugPrinter(page);
  if (keepSales) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  for (const name of [corona, corona, gringa]) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await expect(page.getByTestId('order-total')).toHaveText('$175.00');
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  if (split) {
    await pay.getByLabel('Monto a cobrar').fill('100');
    await pay.getByRole('radio', { name: 'Efectivo' }).check();
    await pay.getByLabel('Recibido').fill('100');
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $75.00');
    await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    await pay.getByRole('button', { name: 'Otra', exact: true }).click();
    await pay.getByLabel('Monto de la propina').fill('11.25');
    await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
    await pay.getByRole('button', { name: 'Cobrar $86.25' }).click();
  } else {
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    await pay.getByRole('button', { name: 'Otra', exact: true }).click();
    await pay.getByLabel('Monto de la propina').fill('26.25');
    await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
    await pay.getByRole('button', { name: 'Cobrar $201.25' }).click();
  }
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar (which
  // also keeps a pushed one off other tests' floors); then it is this folio in "Cuentas cerradas".
  await floorDrawn(page);
  await handOutPaid(page, folio);
  await closedCheck(page, folio).click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
  return { corona, gringa };
}

/** Picks the manager when the sheet asks who, then types Marisol's PIN. */
async function managerPin(page: Page, sheet: Locator, tap?: (t: Locator) => Promise<void>) {
  const marisol = sheet.getByRole('radio', { name: 'Marisol' });
  if ((await marisol.count()) > 0) await (tap === undefined ? marisol.click() : tap(marisol));
  await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
  await typePin(page, '1111');
}

test.describe('give back a whole closed bill (#1851)', () => {
  test('r57: the card bill with its tip in about 8 taps and one PIN; then no Reabrir cuenta', async ({
    page,
  }) => {
    await closedBill(page);
    await expect(page.getByRole('button', { name: 'Reabrir cuenta' })).toBeVisible();
    const { tap, taps } = counted(page);

    await tap(page.getByTestId('refund-whole-button'));
    const sheet = wholeSheet(page);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('refund-whole-part')).toHaveText([
      'Tarjeta: devolver $201.25 en la terminal',
    ]);
    // no reason yet: the keys do nothing
    await expect(sheet.locator('.pin-key').first()).toBeDisabled();
    await tap(sheet.getByRole('radio', { name: 'Problema de calidad' }));
    await managerPin(page, sheet, tap);

    const done = page.getByTestId('refund-whole-done');
    await expect(done).toContainText(
      'Devuelve $201.25 en la terminal de tarjeta. Aquí solo se anota.',
    );
    await tap(page.getByTestId('refund-whole-listo'));
    // open the sheet, a reason, (the manager), Listo; 4 PIN digits make it about 8
    expect(taps()).toBeLessThanOrEqual(4);
    await expect(sheet).toHaveCount(0);

    await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
    await expect(page.getByTestId('closed-total')).toHaveText('$175.00');
    await expect(page.getByTestId('closed-refunded')).toHaveText('−$175.00');
    await expect(page.getByTestId('closed-total-now')).toHaveText('$0.00');
    await expect(page.getByTestId('closed-all-back')).toHaveText('Cuenta devuelta por completo');
    await expect(page.getByTestId('payment-refund')).toHaveText(
      'Devuelto $175.00 de Tarjeta · toda la cuenta · propina $26.25',
    );
    await expect(page.getByRole('button', { name: 'Reabrir cuenta' })).toHaveCount(0);
    await expect(page.getByTestId('refund-whole-button')).toHaveCount(0);
    await expect(page.getByTestId('refund-dish-button')).toHaveCount(0);
  });

  test('a Corona already given back: the whole bill gives back what is left', async ({ page }) => {
    const { corona } = await closedBill(page);
    await page.getByRole('button', { name: 'Devolver un platillo' }).click();
    const one = page.getByRole('dialog', { name: /^Devolver un platillo de / });
    await one.getByRole('button', { name: new RegExp(corona) }).click();
    await one.getByRole('radio', { name: 'No llegó a la mesa' }).click();
    await managerPin(page, one);
    await page.getByTestId('refund-listo').click();
    await expect(one).toHaveCount(0);
    await expect(page.getByTestId('closed-total-now')).toHaveText('$130.00');

    await page.getByTestId('refund-whole-button').click();
    const sheet = wholeSheet(page);
    await expect(sheet.getByTestId('refund-whole-part')).toHaveText([
      'Tarjeta: devolver $156.25 en la terminal',
    ]);
    await sheet.getByRole('radio', { name: 'Otro motivo' }).click();
    await managerPin(page, sheet);
    await page.getByTestId('refund-whole-listo').click();
    await expect(page.getByTestId('closed-total-now')).toHaveText('$0.00');
    await expect(page.getByRole('button', { name: 'Reabrir cuenta' })).toHaveCount(0);
  });

  test('cash and card: one amount each, and the server takes it unflagged and proven', async ({
    page,
  }) => {
    const { gringa } = await closedBill(page, { split: true, keepSales: false });
    await page.getByTestId('refund-whole-button').click();
    const sheet = wholeSheet(page);
    await expect(sheet.getByTestId('refund-whole-part')).toHaveText([
      'Efectivo: entregar $100.00 del cajón',
      'Tarjeta: devolver $86.25 en la terminal',
    ]);
    await sheet.getByRole('radio', { name: 'Se cobró de más' }).click();
    await managerPin(page, sheet);
    const done = page.getByTestId('refund-whole-done');
    await expect(done).toContainText('Entrega $100.00 del cajón.');
    await expect(done).toContainText(
      'Devuelve $86.25 en la terminal de tarjeta. Aquí solo se anota.',
    );
    await page.getByTestId('refund-whole-listo').click();
    await expect(page.getByTestId('closed-total-now')).toHaveText('$0.00');

    // The sync engine pushes at its next cycle (every 5 s).
    await expect
      .poll(
        async () => {
          for (const id of (await listOrderIds(page.request, OWNER, 'status=closed')).reverse()) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const body = (await answer.json()) as {
              flags?: string[];
              lines?: { name: string }[];
              events?: {
                kind: string;
                unproven?: boolean;
                data?: { amount?: number; tip?: number; whole_bill_id?: string };
              }[];
            };
            if (!(body.lines ?? []).some((l) => l.name === gringa)) continue;
            const parts = (body.events ?? []).filter((e) => e.kind === 'dish_refunded');
            if (parts.length === 0) return null;
            return {
              parts: parts.map((e) => [e.data?.amount, e.data?.tip, e.unproven ?? false]).sort(),
              wholes: new Set(parts.map((e) => e.data?.whole_bill_id)).size,
              // The dishes made through the API are not in the mock's menu check (unrelated here).
              flags: (body.flags ?? []).filter((f) => f !== 'unknown_menu_item'),
            };
          }
          return null;
        },
        { timeout: 30_000 },
      )
      .toEqual({
        parts: [
          [10000, 0, false],
          [7500, 1125, false],
        ],
        wholes: 1,
        flags: [],
      });
  });
});
