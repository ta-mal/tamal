import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  openPay,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1800 (proposed, recommended default "descuentos-en-corte"; waiter loop round 44): Marisol
 * (manager, 1111) gives her table a 50 % "Comida de personal" on the whole bill (no PIN: she may
 * discount), charges it by card and closes the drawer Beto (cashier, 2222) opened. The corte's
 * "Para revisar" shows "Descuentos" closed with its count and the total the corte prints (0 extra
 * taps); one tap opens it to the reason with its subtotal and the case: the bill and table, the
 * whole bill, 50 %, who gave it and when. A tablet, a table and a dish of the test's own; sales
 * stay on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Descuento / });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page, name: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

/** Marisol's table: the dish, 50 % "Comida de personal" on the whole bill, paid by card. */
async function staffMeal(page: Page, label: string, dish: string): Promise<void> {
  await enter(page, 'Marisol', '1111');
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$180.00');
  await ticket(page).getByRole('button', { name: 'Descuento a la cuenta' }).click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: '50 %' }).click();
  await sheet(page).getByRole('radio', { name: 'Comida de personal' }).click();
  await sheet(page).getByRole('button', { name: 'Aplicar descuento' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$90.00');
  await expect(page.getByTestId('order-discount-note')).toContainText('Lo dio Marisol');

  const charge = ticket(page).getByRole('button', { name: /^Cobrar/ });
  await expect(charge).toBeVisible();
  await openPay(page, charge);
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await pay.getByRole('button', { name: /^Cobrar \$90\.00/ }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
}

test.describe('the corte lists each discount (#1800)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('the manager reads the staff meal by reason, with the bill and who gave it', async ({
    page,
  }, info) => {
    test.setTimeout(240_000);
    const label = await giveOwnTable(page);
    const dish = unique('Cubeta');
    const id = await makeDish(page, dish, 18000);
    try {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await cajaTab(page).click();
      await page.getByLabel('Fondo de caja').fill('1000');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
      await lockTablet(page);

      await staffMeal(page, label, dish);

      // Marisol closes the drawer: $1,000.00, the float; the card is not cash.
      await cajaTab(page).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
      await expect(counting).toBeVisible();
      await counting.getByLabel('Cuántos $500.00').fill('2');
      await expect(counting.getByTestId('counted-total')).toContainText('$1,000.00');
      await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');

      // 0 extra taps: "Descuentos" with its count and the corte's total, closed.
      const cases = page.getByTestId('corte-cases');
      const discounts = cases.getByTestId('corte-cases-discounts');
      await expect(discounts.locator('summary')).toHaveText(/Descuentos\s*1\s*\$90\.00/);
      await expect(discounts.getByTestId('corte-case')).toBeHidden();

      // 1 tap: the reason with its subtotal, then the case
      await discounts.locator('summary').click();
      const reason = discounts.getByTestId('corte-case-reason');
      await expect(reason).toHaveCount(1);
      await expect(reason).toHaveText(/Comida de personal\s*1\s*\$90\.00/);
      const meal = discounts.getByTestId('corte-case');
      await expect(meal).toHaveCount(1);
      await expect(meal).toContainText(/\S+ .*· Toda la cuenta\s*\$90\.00/);
      await expect(meal).toContainText('50%');
      await expect(meal).toContainText(/Dio Marisol \d{2}:\d{2}/);
      await expect(meal).not.toContainText('Autorizó');
      await cases.screenshot({ path: info.outputPath('discounts-open.png') });

      // The corte below keeps the total, not the rows twice.
      const paper = page.getByTestId('cash-ticket');
      await expect(paper).toContainText(/Descuentos\s+\$90\.00/);
      await expect(paper).not.toContainText('Comida de personal');
    } finally {
      await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});
