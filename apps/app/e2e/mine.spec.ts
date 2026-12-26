import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * "Mi turno" (#1245, design 08 section 5.9): a person's own shift is one tap from Mesas, on the
 * tablet and on the phone. It shows what they sold, their tips by method, their open tables (each
 * with Cambiar mesero) and what is still only on this tablet. The mock is shared and never reset,
 * so every figure is read before and after the test's own sale, never as an absolute, and the
 * test's own tables carry labels no other run has.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const PHONE = { width: 390, height: 844 };

async function makeDish(page: Page, price: number): Promise<string> {
  const name = `Birria ${Math.random().toString(36).slice(2, 7)}`;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** Opens the test's table and adds the dish once. Ends on the order screen. */
async function addDish(page: Page, label: string, dish: string, total: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText(total);
}

/** "$1,234.50" to 123450. */
function centavosOf(text: string | null): number {
  const found = /\$([\d,]+)\.(\d{2})/.exec(text ?? '');
  if (found === null) throw new Error(`No amount in "${text ?? ''}"`);
  return Number(`${(found[1] ?? '').replaceAll(',', '')}${found[2] ?? ''}`);
}

const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });
const rowOf = (page: Page, label: string): Locator =>
  page.getByTestId('mine').locator('.mine-table', { hasText: `Mesa ${label}` });

async function figures(page: Page) {
  const mine = page.getByTestId('mine');
  await expect(mine.getByTestId('mine-sales')).toBeVisible();
  const hint = (await mine.getByTestId('mine-sales-hint').textContent()) ?? '';
  // #1287: what each total counts is said under it.
  // #1640: each payment is the sale of who held the table when it was taken
  await expect(mine.getByTestId('mine-sales-explain')).toContainText('mientras eran tuyas');
  await expect(mine.getByTestId('mine-tips-explain')).toContainText('sin las revertidas');
  return {
    sales: centavosOf(await mine.getByTestId('mine-sales').textContent()),
    tips: centavosOf(await mine.getByTestId('mine-tips').textContent()),
    bills: Number(/^(\d+) cuenta/.exec(hint)?.[1] ?? '0'),
  };
}

async function leaveClosed(page: Page): Promise<void> {
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
}

test.describe('Mi turno (#1245)', () => {
  test('on the tablet: one tap shows my sales, tips and open tables; I hand a table over in 2', async ({
    page,
  }) => {
    const [first, second] = [await giveOwnTable(page), await giveOwnTable(page)];
    const dish = await makeDish(page, 10000);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');

    // One tap, and the shift is on the screen.
    await mineTab(page).click();
    const before = await figures(page);
    await expect(rowOf(page, first)).toHaveCount(0);
    await expect(page.getByTestId('mine-sync')).toBeVisible();

    // A paid check with a $10.00 cash tip, and a table still open.
    await navigation(page).getByRole('button', { name: 'Mesas' }).click();
    await addDish(page, first, dish, '$100.00');
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByRole('button', { name: 'Otra', exact: true }).click();
    await pay.getByLabel('Monto de la propina').fill('10');
    await pay.getByLabel('Recibido').fill('110');
    await pay.getByRole('button', { name: 'Cobrar $110.00' }).click();
    await leaveClosed(page);
    await addDish(page, second, dish, '$100.00');
    await leaveOrder(page);

    await mineTab(page).click();
    await expect.poll(async () => (await figures(page)).sales).toBe(before.sales + 10000);
    const after = await figures(page);
    expect(after.tips).toBe(before.tips + 1000);
    expect(after.bills).toBe(before.bills + 1);
    await expect(page.getByTestId('mine-tips-methods')).toContainText('Efectivo');
    await expect(rowOf(page, first)).toHaveCount(0);
    await expect(rowOf(page, second)).toContainText('$100.00');

    // Leaving with an open table asks first, and "Ver mis mesas" brings the person back here.
    await page.getByRole('button', { name: 'Bloquear' }).click();
    const leave = page.getByTestId('leave-sheet');
    await expect(leave).toContainText('abierta');
    await leave.getByRole('button', { name: 'Ver mis mesas' }).click();
    await expect(leave).not.toBeVisible();
    await expect(rowOf(page, second)).toBeVisible();

    // Cambiar mesero: 2 taps, and the table leaves my list.
    await rowOf(page, second).getByRole('button', { name: 'Cambiar mesero' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Ana', exact: true }).click();
    await expect(page.getByTestId('mine-done')).toContainText(`Mesa ${second} pasó a Ana.`);
    await expect(rowOf(page, second)).toHaveCount(0);

    // Ana finds it in her own shift.
    await page.getByRole('button', { name: 'Bloquear' }).click();
    const again = page.getByTestId('leave-sheet');
    if (await again.isVisible()) await again.getByRole('button', { name: 'Salir así' }).click();
    await enter(page, 'Ana', '3333');
    await mineTab(page).click();
    await expect(rowOf(page, second)).toBeVisible();
    await expect(rowOf(page, first)).toHaveCount(0);
  });

  test('on the phone: one tap on the bar shows my open table, and leaving asks first', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    const label = await giveOwnTable(page);
    const dish = await makeDish(page, 10000);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await addDish(page, label, dish, '$100.00');
    await leaveOrder(page);

    await mineTab(page).click();
    await expect(rowOf(page, label)).toContainText('$100.00');
    await expect(page.getByTestId('mine-owed')).toBeVisible();
    const tap = await rowOf(page, label)
      .getByRole('button', { name: 'Cambiar mesero' })
      .boundingBox();
    expect(tap?.height ?? 0).toBeGreaterThanOrEqual(44);
    // Nothing runs off the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      PHONE.width,
    );

    await page.getByRole('button', { name: 'Bloquear' }).click();
    await expect(page.getByTestId('leave-sheet')).toContainText('abierta');
    await page.getByTestId('leave-sheet').getByRole('button', { name: 'Salir así' }).click();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  });
});
