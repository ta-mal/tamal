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
} from './helpers';

/**
 * Reprinting the receipt of a closed check from the floor (#727), against the mock API. Every
 * test sells a takeout order of its own dish (no table is shared with another spec) and keeps
 * what it sells on its own tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

/** What the native shell does: records each receipt and whether it opened the drawer. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      receipts: { drawer: boolean }[];
      printerDown: string | null;
      tamalPrinter: unknown;
    };
    w.receipts = [];
    w.printerDown = null;
    w.tamalPrinter = {
      print: (job: { document?: string; ticket: { openDrawer?: boolean } }) => {
        if (w.printerDown !== null) return Promise.resolve({ ok: false, reason: w.printerDown });
        if (job.document === 'receipt') w.receipts.push({ drawer: job.ticket.openDrawer === true });
        return Promise.resolve({ ok: true });
      },
    };
  });
}
const receipts = (page: Page) =>
  page.evaluate(() => (window as unknown as { receipts: { drawer: boolean }[] }).receipts);

/**
 * A takeout order of one dish, paid in cash by the cashier (Beto), closed and handed over; gives
 * the button that reprints its receipt in "Cuentas cerradas" (this test's own check, not one
 * another test pushed).
 */
async function paidCheck(page: Page): Promise<Locator> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Pozole');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 14000 },
  });
  expect(made.ok()).toBe(true);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Recibido').fill('200');
  await pay.getByRole('button', { name: 'Cobrar $140.00' }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Recibo impreso.');
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar.
  await floorDrawn(page);
  await handOutPaid(page, folio);
  return page
    .getByTestId('closed-checks')
    .locator('li', { has: page.locator('.pos-folio', { hasText: new RegExp(`^${folio}$`) }) })
    .getByTestId('reprint-receipt');
}

test.describe('reprint a closed receipt (#727)', () => {
  test('a copy comes out without opening the drawer, and says so', async ({ page }) => {
    const reprint = await paidCheck(page);
    // The first receipt opened the drawer: Beto took the cash.
    expect(await receipts(page)).toEqual([{ drawer: true }]);
    await reprint.click();
    await expect(page.getByTestId('reprint-note')).toContainText('reimpreso.');
    expect(await receipts(page)).toEqual([{ drawer: true }, { drawer: false }]);
  });

  test('a printer that fails says why and a second try prints it', async ({ page }) => {
    const reprint = await paidCheck(page);
    await page.evaluate(() => {
      (window as unknown as { printerDown: string | null }).printerDown = 'paper_out';
    });
    await reprint.click();
    await expect(page.getByTestId('reprint-note')).toContainText('se acabó el papel.');
    await page.evaluate(() => {
      (window as unknown as { printerDown: string | null }).printerDown = null;
    });
    await reprint.click();
    await expect(page.getByTestId('reprint-note')).toContainText('reimpreso.');
    expect(await receipts(page)).toHaveLength(2);
  });
});
