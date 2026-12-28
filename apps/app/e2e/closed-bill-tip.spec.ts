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

/**
 * #1787 (waiter loop r41, proposed "propina-en-cuenta-cerrada"): a closed account shows each
 * payment's tip, what it charged and, for cash, what was handed over and the change, so the
 * figures add up on screen; after a dish refund it says "Devuelto" and "Total actual", and the
 * receipt reprinted then prints the same figures. A takeout of a Gringa ($85.00) and a beer
 * ($45.00), paid card $85.00 + $8.50 tip, then cash $45.00 + $4.50 tip with $100.00 handed over;
 * the manager reads it on a phone and on a tablet and refunds the beer from the card. Every test
 * makes its own dishes and tablet (a takeout takes no table); its sales stay on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** The printer takes every job; a receipt's blocks are kept to read what it printed. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { receipts: string[]; tamalPrinter: unknown };
    w.receipts = [];
    w.tamalPrinter = {
      print: (job: { document?: string; ticket: { blocks: unknown[] } }) => {
        if (job.document === 'receipt') w.receipts.push(JSON.stringify(job.ticket.blocks));
        return Promise.resolve({ ok: true });
      },
    };
  });
}
const receipts = (page: Page) =>
  page.evaluate(() => (window as unknown as { receipts: string[] }).receipts);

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

/** Every "$1,234.56" of a text, in centavos. */
const amounts = (text: string): number[] =>
  [...text.matchAll(/\$([\d,]+)\.(\d{2})/g)].map(
    (m) => Number((m[1] ?? '').replaceAll(',', '')) * 100 + Number(m[2]),
  );

/** The takeout, paid in two parts with tips and closed; gives the beer's name and the folio. */
async function paidWithTips(page: Page): Promise<{ beer: string; folio: string }> {
  const gringa = unique('Gringa');
  const beer = unique('Cerveza');
  await makeDish(page, gringa, 8500);
  await makeDish(page, beer, 4500);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  for (const name of [gringa, beer]) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await expect(page.getByTestId('order-total')).toHaveText('$130.00');
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Monto a cobrar').fill('85');
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByRole('button', { name: 'Otra', exact: true }).click();
  await pay.getByLabel('Monto de la propina').fill('8.5');
  await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await pay.getByRole('button', { name: 'Cobrar $93.50' }).click();
  await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $45.00');
  await page.getByRole('button', { name: 'Cobrar el resto' }).click();
  await pay.getByRole('radio', { name: 'Efectivo' }).check();
  await pay.getByRole('button', { name: 'Otra', exact: true }).click();
  await pay.getByLabel('Monto de la propina').fill('4.5');
  await pay.getByLabel('Recibido').fill('100');
  await pay.getByRole('button', { name: /^Cobrar \$49\.50/ }).click();
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar.
  await floorDrawn(page);
  await handOutPaid(page, folio);
  return { beer, folio };
}

// The sizes of #1784's layout spec: the new lines stay inside the one-column closed bill.
const SIZES = [
  { name: 'phone 390x844', width: 390, height: 844 },
  { name: 'tablet 1024x768', width: 1024, height: 768 },
  { name: 'tablet 1280x800', width: 1280, height: 800 },
  { name: 'tablet 1366x1024', width: 1366, height: 1024 },
];

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(target: Locator): Promise<Box> {
  await expect(target).toBeVisible();
  const found = await target.boundingBox();
  if (found === null) throw new Error('An element of the closed bill has no box.');
  return found;
}

/** True when the two boxes share more than a 1 px sliver. */
function overlaps(a: Box, b: Box): boolean {
  const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const down = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return across > 1 && down > 1;
}

/** `inner` sits inside `outer`, give or take a pixel. */
function inside(inner: Box, outer: Box): boolean {
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  );
}

test.describe('a closed account shows the tips and what a refund left (#1787)', () => {
  for (const size of SIZES) {
    test(`${size.name}: every payment adds up; Devuelto and Total actual after a refund`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const { beer, folio } = await paidWithTips(page);
      await page.setViewportSize({ width: size.width, height: size.height });
      // this test's own bill: the shared mock holds other tests' closed orders too
      const card = page.getByTestId('closed-checks').locator('.pos-card', {
        has: page.locator('.pos-folio', { hasText: new RegExp(`^${folio}$`) }),
      });
      await expect(card).toHaveCount(1);
      await card.click();
      const account = page.getByTestId('closed-account');
      await expect(account.getByTestId('closed-total')).toHaveText('$130.00');

      const lines = account.getByTestId('payment-line');
      await expect(lines).toHaveText([
        'Tarjeta $85.00 + propina $8.50 = $93.50 cobrados',
        'Efectivo $45.00 + propina $4.50 · recibido $100.00 · cambio $50.50',
      ]);
      // cash: what was handed over is what went on the bill, the tip and the change
      const [applied, tip, received, change] = amounts((await lines.nth(1).textContent()) ?? '');
      expect((applied ?? 0) + (tip ?? 0) + (change ?? 0)).toBe(received);
      // card: what was charged is what went on the bill and the tip
      const [cardApplied, cardTip, charged] = amounts((await lines.nth(0).textContent()) ?? '');
      expect((cardApplied ?? 0) + (cardTip ?? 0)).toBe(charged);
      await expect(account.getByTestId('closed-refunded')).toHaveCount(0);

      // the beer back on the card, with the manager's PIN
      await account.getByRole('button', { name: 'Devolver un platillo' }).click();
      const sheet = page.getByRole('dialog', { name: /^Devolver un platillo de / });
      await expect(sheet).toBeVisible();
      await sheet.getByRole('button', { name: new RegExp(beer) }).click();
      await sheet.getByRole('radio', { name: 'Se cobró de más' }).click();
      await expect(sheet.getByRole('radio', { name: /^Tarjeta/ })).toBeChecked();
      await expect(sheet.getByTestId('refund-amount')).toHaveText(
        'Se devuelven $45.00 a la tarjeta',
      );
      const marisol = sheet.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(page.getByTestId('refund-done')).toContainText('Devuelve $45.00');
      await page.getByTestId('refund-listo').click();
      await expect(sheet).toHaveCount(0);

      await expect(account.getByTestId('closed-total')).toHaveText('$130.00');
      await expect(account.getByTestId('closed-refunded')).toHaveText('−$45.00');
      await expect(account.getByTestId('closed-total-now')).toHaveText('$85.00');
      await expect(account.getByText('Total actual', { exact: true })).toBeVisible();
      // the payment still says what the card was charged
      await expect(lines.first()).toHaveText('Tarjeta $85.00 + propina $8.50 = $93.50 cobrados');

      // #1784's one-column layout holds with the new lines: nothing over anything else
      const whole = await box(account);
      const dishes = await box(account.getByTestId('closed-lines'));
      const total = await box(account.locator('.pos-bill-total'));
      const refunded = await box(account.getByTestId('closed-refunded').locator('..'));
      const now = await box(account.getByTestId('closed-total-now').locator('..'));
      const payments = await box(account.locator('.pos-payments'));
      const rows = [total, refunded, now, payments];
      for (const [at, each] of rows.entries()) {
        expect(inside(each, whole), `row ${String(at)} inside the closed bill`).toBe(true);
        expect(overlaps(each, dishes), `row ${String(at)} over the dishes`).toBe(false);
        for (const other of rows.slice(at + 1)) {
          expect(overlaps(each, other), `row ${String(at)} over a later row`).toBe(false);
        }
      }
      expect(dishes.y + dishes.height, 'dishes end before the total').toBeLessThanOrEqual(
        total.y + 1,
      );
      expect(total.y + total.height, 'Devuelto under the total').toBeLessThanOrEqual(
        refunded.y + 1,
      );
      expect(refunded.y + refunded.height, 'Total actual under Devuelto').toBeLessThanOrEqual(
        now.y + 1,
      );
      for (let at = 0; at < 2; at += 1) {
        const line = await box(lines.nth(at));
        expect(inside(line, payments), `payment ${String(at)} inside its list`).toBe(true);
      }

      // the receipt reprinted now prints the same figures
      const before = (await receipts(page)).length;
      await account.getByRole('button', { name: 'Reimprimir recibo' }).click();
      await expect(page.getByTestId('reprint-note')).toContainText('reimpreso');
      await expect.poll(async () => (await receipts(page)).length).toBe(before + 1);
      const paper = (await receipts(page)).at(-1) ?? '';
      for (const text of [
        'Cobrado',
        '$93.50',
        'Recibido',
        '$100.00',
        '$50.50',
        'Devuelto',
        '-$45.00',
        'TOTAL ACTUAL',
        '$85.00',
      ]) {
        expect(paper, text).toContain(text);
      }
    });
  }
});
