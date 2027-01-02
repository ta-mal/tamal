import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  lockTablet,
  openPay,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2345 (proposed, recommended default; blind loop r176): mid-service Marisol (manager, 1111)
 * gives a 10 % "Promoción" on a whole bill, a "Cortesía" on one dish and voids a drink. "Ventas
 * de hoy" (1 tap) shows "Cancelaciones" and, under it, a closed "Descuentos y cortesías N · $X";
 * one tap lists each case (who, when, what, why, how much) with the corte's own lists. A cashier
 * has no "Ventas de hoy", so no such line. The day's discounts of other tests on the shared mock
 * may be on the tablet too: the line's count and total are checked against the cases it lists,
 * and this test's own cases exactly.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Descuento / });
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const money = (text: string) => Math.round(Number(text.replace(/[^0-9.]/g, '')) * 100);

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

async function addDish(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
}

async function openTable(page: Page, label: string): Promise<void> {
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
}

async function chargeByCard(page: Page, pesos: string): Promise<void> {
  const charge = ticket(page).getByRole('button', { name: /^Cobrar/ });
  await expect(charge).toBeVisible();
  await openPay(page, charge);
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await pay.getByRole('button', { name: new RegExp(`^Cobrar \\${pesos}`) }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
}

/** Mesa 1: the whole bill 10 % "Promoción" ($175.00 dish, -$17.50), paid by card. */
async function promoTable(page: Page, label: string, dish: string): Promise<void> {
  await openTable(page, label);
  await addDish(page, dish);
  await expect(page.getByTestId('order-total')).toHaveText('$175.00');
  await ticket(page).getByRole('button', { name: 'Descuento a la cuenta' }).click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: '10 %' }).click();
  await sheet(page).getByRole('radio', { name: 'Promoción' }).click();
  await sheet(page).getByRole('button', { name: 'Aplicar descuento' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$157.50');
  await chargeByCard(page, '$157.50');
}

/** Mesa 2: a courtesy on a $85.00 dish, a $45.00 drink voided, a $30.00 dish paid. */
async function courtesyAndVoid(
  page: Page,
  label: string,
  comped: string,
  drink: string,
  plain: string,
): Promise<void> {
  await openTable(page, label);
  for (const dish of [comped, drink, plain]) await addDish(page, dish);
  await expect(page.getByTestId('order-total')).toHaveText('$160.00');
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  const back = page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' });
  await back.or(ticket(page).getByText('Todo enviado')).first().waitFor();
  if (await back.isVisible()) await back.click();
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  await ticket(page).locator('.pos-tline-main', { hasText: comped }).click();
  await ticket(page)
    .getByRole('button', { name: `Descuento en ${comped}` })
    .click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('radio', { name: 'Cortesía', exact: true }).click();
  await sheet(page).getByRole('radio', { name: 'Queja del cliente' }).click();
  await sheet(page).getByRole('button', { name: 'Aplicar descuento' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$75.00');

  await ticket(page).locator('.pos-tline-main', { hasText: drink }).click();
  await ticket(page)
    .getByRole('button', { name: `Anular ${drink}` })
    .click();
  const voiding = page.getByRole('dialog', { name: /^Anular / });
  await expect(voiding).toBeVisible();
  await voiding.getByText('Problema de calidad').click();
  await voiding.getByText('Sí, ya se preparó (merma)').click();
  await expect(voiding).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$30.00');
  await chargeByCard(page, '$30.00');
}

test.describe('Ventas de hoy lists the discounts and courtesies (TM-2345)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('a closed line with count and total opens, in 1 tap, to who gave what and why', async ({
    page,
  }, info) => {
    test.setTimeout(300_000);
    const mesa1 = await giveOwnTable(page);
    const mesa2 = await giveOwnTable(page);
    const promo = unique('Gringa');
    const comped = unique('Pastor');
    const drink = unique('Corona');
    const plain = unique('Agua');
    const ids = [
      await makeDish(page, promo, 17500),
      await makeDish(page, comped, 8500),
      await makeDish(page, drink, 4500),
      await makeDish(page, plain, 3000),
    ];
    try {
      await pairByLink(page);
      await enter(page, 'Marisol', '1111');
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByLabel('Fondo de caja').fill('1000');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      await promoTable(page, mesa1, promo);
      await floorDrawn(page);
      await courtesyAndVoid(page, mesa2, comped, drink, plain);

      // the server holds the void once the tablet has pushed the bill
      await expect
        .poll(
          async () => {
            const day = await page.request.get('/v1/reports/voids', { headers: OWNER });
            return JSON.stringify(await day.json()).includes(drink);
          },
          { timeout: 60_000 },
        )
        .toBe(true);

      await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
      await expect(page.getByTestId('today-updated')).toBeVisible();
      const voids = page.getByTestId('today-voids');
      await expect(voids.locator('summary')).toContainText('Cancelaciones');
      const given = page.getByTestId('today-discounts');
      // 0 taps: the closed line, under "Cancelaciones", with its count and total
      const line = given.locator(':scope > summary');
      await expect(line).toContainText('Descuentos y cortesías');
      await expect(given.getByTestId('corte-case').first()).toBeHidden();
      const [count, total] = await Promise.all([
        line.locator('.corte-case-count').innerText(),
        line.locator('.corte-case-amount').innerText(),
      ]);
      expect(Number(count)).toBeGreaterThanOrEqual(2);
      expect(money(total)).toBeGreaterThanOrEqual(10250);

      // 1 tap: this test's own promo and courtesy, who, when, why and how much
      await line.click();
      const promoCase = given.getByTestId('corte-case').filter({ hasText: mesa1 });
      await expect(promoCase).toHaveCount(1);
      await expect(promoCase).toContainText('Toda la cuenta');
      await expect(promoCase).toContainText('$17.50');
      await expect(promoCase).toContainText(/Dio Marisol \d{2}:\d{2}/);
      await expect(given.getByText('Promoción').first()).toBeVisible();
      const courtesyCase = given.getByTestId('corte-case').filter({ hasText: comped });
      await expect(courtesyCase).toHaveCount(1);
      await expect(courtesyCase).toContainText(`1 ${comped} · `);
      await expect(courtesyCase).toContainText('$85.00');
      await expect(courtesyCase).toContainText(/Dio Marisol \d{2}:\d{2}/);
      await expect(given.getByText('Queja del cliente').first()).toBeVisible();

      // the line's count and total are what it lists: every case is one, the corte's own sums
      const amounts = await given
        .getByTestId('corte-case')
        .locator('.corte-case-amount')
        .allInnerTexts();
      const omitted = await given.locator('.corte-case-more').count();
      if (omitted === 0) {
        expect(amounts.length).toBe(Number(count));
        expect(amounts.map(money).reduce((a, b) => a + b, 0)).toBe(money(total));
      }
      await page.screenshot({ path: info.outputPath('ventas-hoy-descuentos.png') });

      // Marisol closes the drawer, leaving nothing open
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
      await expect(counting).toBeVisible();
      await counting.getByLabel('Cuántos $500.00').fill('2');
      await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
      await lockTablet(page);

      // a cashier has no "Ventas de hoy", so no line on it either
      await enter(page, 'Beto', '2222');
      const nav = navigation(page);
      await expect(nav.getByRole('button', { name: 'Caja' })).toBeVisible();
      await expect(nav.getByRole('button', { name: 'Ventas de hoy' })).toHaveCount(0);
      await expect(page.getByTestId('today-discounts')).toHaveCount(0);
    } finally {
      for (const id of ids) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});
