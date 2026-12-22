import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * Cash in few taps (#1136), against the mock API: from Mesas the cashier taps the table, "Cobrar",
 * then "Exacto" or a bill, and a check paid exactly closes and returns to Mesas on its own. The
 * mock is shared and never reset: every dish has its own name and every test its own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

/** What the native shell does: takes every document, and can be told to fail. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printerDown: string | null; tamalPrinter: unknown };
    w.printerDown = null;
    w.tamalPrinter = {
      print: () =>
        Promise.resolve(
          w.printerDown === null ? { ok: true } : { ok: false, reason: w.printerDown },
        ),
    };
  });
}

/** A tablet on Mesas, signed in as `person`, with a $210.00 check open on a table of its own. */
async function floorWithCheck(
  page: Page,
  person = { name: 'Beto', pin: '2222' },
  price = 21000,
): Promise<string> {
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, person.name, person.pin);
  await table(page, label).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  // Sent, so Cobrar from the table opens the sheet with no question (#1194, #1153).
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(table(page, label)).toContainText('$210.00');
  return label;
}

test.describe('cash in few taps (#1136)', () => {
  test('exact: table, Cobrar, Exacto, and Mesas is back with the table free (no Listo)', async ({
    page,
  }) => {
    const own = await floorWithCheck(page);
    await table(page, own).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    // Cash is already chosen: "Exacto" is the one tap that takes the payment.
    await expect(pay(page).getByRole('radio', { name: 'Efectivo' })).toBeChecked();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
    await expect(table(page, own)).toContainText('Libre');
  });

  test('the bills come from what is due, and a bill shows its change until Listo', async ({
    page,
  }) => {
    const own = await floorWithCheck(page);
    await table(page, own).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    const buttons = pay(page).locator('.pos-quick-cash .pos-chip');
    await expect(buttons).toHaveText(['Exacto', '$250.00', '$300.00', '$500.00']);
    await pay(page).getByRole('button', { name: '$300.00', exact: true }).click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $90.00');
    // A change screen waits for the cashier: it does not leave by itself.
    await page.waitForTimeout(2000);
    await expect(page.getByTestId('change-due')).toBeVisible();
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(table(page, own)).toContainText('Libre');
  });

  test('Exacto on part of the check pays that part and keeps the sheet for the rest', async ({
    page,
  }) => {
    const own = await floorWithCheck(page);
    await table(page, own).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await pay(page).getByLabel('Monto a cobrar').fill('100');
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $110.00');
    await page.waitForTimeout(2000);
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('a receipt that does not print keeps the sheet, with its retry', async ({ page }) => {
    const own = await floorWithCheck(page);
    await page.evaluate(() => {
      (window as unknown as { printerDown: string }).printerDown = 'offline';
    });
    await table(page, own).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Intentar otra vez' })).toBeVisible();
    await page.waitForTimeout(2000);
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('a waiter opens the table straight on its order, with no Cobrar (#1166)', async ({
    page,
  }) => {
    const own = await floorWithCheck(page, { name: 'Ana', pin: '3333' });
    await table(page, own).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${own}` })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Cobrar/ })).toHaveCount(0);
  });
});
