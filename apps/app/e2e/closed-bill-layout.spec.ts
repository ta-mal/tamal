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
 * #1784: a closed bill opened from "Cuentas cerradas" lays out in the column it sits in, not by
 * the screen's width. A takeout of two dishes (one long name), paid in cash, then opened from the
 * floor at a phone and at three tablet sizes: dish names stay readable, and no dish row, the
 * total, the payments or a "Rehacer" button sits over another. Against the mock API with a
 * tablet and dishes of its own; the sale stays on the tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
/** The dishes a test made, taken off the shared menu when it ends. */
const dishIds: string[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  dishIds.push(((await made.json()) as { id: string }).id);
}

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

/** A closed takeout of two dishes paid in cash; the cashier is on its closed account. */
async function closedBill(page: Page): Promise<string[]> {
  const dishes = [unique('Gringa de pastor con queso'), unique('Cerveza Corona')];
  await makeDish(page, dishes[0] ?? '', 8500);
  await makeDish(page, dishes[1] ?? '', 4500);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  for (const name of dishes) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await expect(page.getByTestId('order-total')).toHaveText('$130.00');
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a la mesa' }).click();
  await expect(page.locator('.pos-order-head .pos-folio')).toHaveText(/\S/);
  const folio = ((await page.locator('.pos-order-head .pos-folio').textContent()) ?? '').trim();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('radio', { name: 'Efectivo' }).check();
  await pay.getByLabel('Recibido').fill('200');
  await pay.getByRole('button', { name: 'Cobrar $130.00' }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar.
  await floorDrawn(page);
  await handOutPaid(page, folio);
  await page.getByTestId('closed-checks').locator('.pos-card').first().click();
  await expect(page.getByTestId('closed-account')).toBeVisible();
  await expect(page.getByTestId('closed-total')).toHaveText('$130.00');
  return dishes;
}

const SIZES = [
  { name: 'phone 390x844', width: 390, height: 844 },
  { name: 'tablet 1024x768', width: 1024, height: 768 },
  { name: 'tablet 1280x800', width: 1280, height: 800 },
  { name: 'tablet 1366x1024', width: 1366, height: 1024 },
];

test.describe('the closed bill lays out by its own column (#1784)', () => {
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  for (const size of SIZES) {
    test(`${size.name}: names readable, nothing over anything else`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: size.width, height: size.height });
      await closedBill(page);

      const account = page.getByTestId('closed-account');
      const rows = account.getByTestId('closed-lines').locator('li');
      await expect(rows).toHaveCount(2);
      const remakes = account.getByRole('button', { name: /^Rehacer / });
      await expect(remakes).toHaveCount(2);

      // each dish name has room to be read: not squeezed into a sliver
      for (let at = 0; at < 2; at += 1) {
        const name = await box(rows.nth(at).locator('span').first());
        expect(name.width, `dish name ${String(at)} width`).toBeGreaterThanOrEqual(120);
      }

      const total = await box(account.locator('.pos-bill-total'));
      const sums = await box(account.locator('.pos-bill-sums'));
      const payments = await box(account.locator('.pos-payments'));
      const list = await box(account.getByTestId('closed-lines'));
      // the total and the payments come after the dishes, not over them
      expect(list.y + list.height, 'dishes end before the sums').toBeLessThanOrEqual(sums.y + 1);
      expect(overlaps(total, payments), 'total over payments').toBe(false);

      const rowBoxes: Box[] = [];
      const remakeBoxes: Box[] = [];
      for (let at = 0; at < 2; at += 1) {
        rowBoxes.push(await box(rows.nth(at)));
        remakeBoxes.push(await box(remakes.nth(at)));
      }
      for (let at = 0; at < 2; at += 1) {
        const mine = remakeBoxes[at];
        const row = rowBoxes[at];
        if (mine === undefined || row === undefined) throw new Error('missing box');
        // the button sits inside its own row, and covers no figure
        expect(mine.x, 'Rehacer inside its row').toBeGreaterThanOrEqual(row.x - 1);
        expect(mine.x + mine.width, 'Rehacer inside its row').toBeLessThanOrEqual(
          row.x + row.width + 1,
        );
        expect(overlaps(mine, total), 'Rehacer over the total').toBe(false);
        expect(overlaps(mine, sums), 'Rehacer over the sums').toBe(false);
        expect(overlaps(mine, payments), 'Rehacer over the payments').toBe(false);
        const money = await box(rows.nth(at).locator('.pos-bill-money'));
        expect(overlaps(mine, money), 'Rehacer over the dish price').toBe(false);
        const other = rowBoxes[1 - at];
        if (other !== undefined) {
          expect(overlaps(row, other), 'dish rows over each other').toBe(false);
          expect(overlaps(mine, other), 'Rehacer over another row').toBe(false);
        }
        expect(overlaps(row, total), 'dish row over the total').toBe(false);
        expect(overlaps(row, payments), 'dish row over the payments').toBe(false);
      }
    });
  }
});
