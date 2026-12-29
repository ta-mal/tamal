import type { Locator } from '@playwright/test';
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
  typePin,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1686 (proposed, recommended default "corte-con-detalle"; waiter loop round 24): at the night
 * close the manager reviews who did what. Beto (cashier, 2222) opens the drawer; Ana (waiter,
 * 3333) takes a drink off her table with Marisol's PIN (manager, 1111), has a dish remade and
 * charges it by card; Beto reverts the card with Marisol's PIN. Marisol closes the drawer: the
 * corte opens with "Para revisar", three closed groups with their count and sum (0 extra taps),
 * and each opens with one tap to the dish or payment, the reason, who did it and who allowed it.
 * A tablet, a table and dishes of the test's own; sales stay on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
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

async function addDish(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
}

/** Ana's table: both dishes sent; the drink taken off with Marisol's PIN; the dish remade. */
async function anasTable(page: Page, label: string, food: string, drink: string): Promise<void> {
  await enter(page, 'Ana', '3333');
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  await addDish(page, food);
  await addDish(page, drink);
  await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
  const back = page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' });
  await back.or(ticket(page).getByText('Todo enviado')).first().waitFor();
  if (await back.isVisible()) await back.click();
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  await ticket(page)
    .getByRole('button', { name: `Anular ${drink}` })
    .click();
  const voiding = page.getByRole('dialog', { name: /^Anular / });
  await expect(voiding).toBeVisible();
  await voiding.getByRole('radio', { name: 'Se acabó' }).click();
  await voiding.getByRole('radio', { name: 'No, no se preparó' }).click();
  await typePin(page, '1111');
  await expect(voiding).toHaveCount(0);

  await ticket(page)
    .getByRole('button', { name: `Rehacer ${food}`, exact: true })
    .click();
  const remake = page.getByRole('dialog', { name: `Rehacer ${food}` });
  await expect(remake).toBeVisible();
  await remake.getByRole('button', { name: 'Sin cebolla', exact: true }).click();
  await remake.getByRole('button', { name: 'Enviar a cocina' }).click();
  await expect(remake).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$45.00');
  await lockTablet(page);
}

/** Beto charges the table by card, then reopens the bill and reverts the card, both with Marisol's PIN. */
async function betoReverts(page: Page, label: string): Promise<void> {
  await enter(page, 'Beto', '2222');
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  const charge = ticket(page).getByRole('button', { name: /^Cobrar/ });
  await expect(charge).toBeVisible();
  await openPay(page, charge);
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await pay.getByRole('button', { name: /^Cobrar \$45\.00/ }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
  await floorDrawn(page);
  await page.getByTestId('closed-checks').locator('.pos-card', { hasText: label }).click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reabrir cuenta' }).click();
  const reopen = page.getByRole('dialog', { name: /^Reabrir la cuenta / });
  await expect(reopen).toBeVisible();
  await reopen.getByRole('radio', { name: 'El pago con tarjeta no pasó' }).click();
  await reopen.getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(reopen).toHaveCount(0);
  const strip = page.getByRole('region', { name: 'Cobros de la cuenta' });
  await expect(strip).toContainText('Tarjeta $45.00');
  await strip.getByRole('button', { name: 'Revertir' }).click();
  const reverse = page.getByRole('dialog', { name: /^Revertir el cobro de Tarjeta/ });
  await expect(reverse).toBeVisible();
  await reverse.getByRole('radio', { name: 'Se cobró mal' }).click();
  await reverse.getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(reverse).toHaveCount(0);
  await expect(strip).toContainText('Revertido');
  await lockTablet(page);
}

test.describe('the corte lists who did what (#1686)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('the manager sees each case in closed groups and opens each with one tap', async ({
    page,
  }, info) => {
    test.setTimeout(300_000);
    const label = await giveOwnTable(page);
    const food = unique('Quesadilla');
    const drink = unique('Coca');
    const ids = [await makeDish(page, food, 4500), await makeDish(page, drink, 3000)];
    try {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await cajaTab(page).click();
      await page.getByLabel('Fondo de caja').fill('1000');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
      await lockTablet(page);

      await anasTable(page, label, food, drink);
      await betoReverts(page, label);

      // Marisol closes the drawer: $1,000.00, the float, nothing else in cash.
      await enter(page, 'Marisol', '1111');
      await cajaTab(page).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
      await expect(counting).toBeVisible();
      await counting.getByLabel('Cuántos $500.00').fill('2');
      await expect(counting.getByTestId('counted-total')).toContainText('$1,000.00');
      await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');

      // 0 extra taps: the groups and their counts are on the screen the close opens on.
      const cases = page.getByTestId('corte-cases');
      await expect(cases).toBeVisible();
      const voids = cases.getByTestId('corte-cases-voids');
      const remakes = cases.getByTestId('corte-cases-remakes');
      const reversed = cases.getByTestId('corte-cases-reversed');
      await expect(voids.locator('summary')).toHaveText(/Cancelaciones\s*1\s*\$30\.00/);
      await expect(remakes.locator('summary')).toHaveText(/Rehechos\s*1\s*costo/);
      await expect(reversed.locator('summary')).toHaveText(/Cobros revertidos\s*1\s*\$45\.00/);
      for (const group of [voids, remakes, reversed]) {
        await expect(group.getByTestId('corte-case')).toBeHidden();
      }
      await cases.screenshot({ path: info.outputPath('closed-groups.png') });

      let taps = 0;
      const open = async (group: Locator) => {
        await expect(group.locator('summary')).toBeVisible();
        taps += 1;
        await group.locator('summary').click();
        await expect(group.getByTestId('corte-case').first()).toBeVisible();
      };
      await open(reversed);
      const card = reversed.getByTestId('corte-case');
      await expect(card).toHaveCount(1);
      await expect(card).toContainText(/Tarjeta · \S+\s*\$45\.00/);
      await expect(card).toContainText('Motivo: Se cobró mal');
      await expect(card).toContainText(/Revirtió Beto \d{2}:\d{2} · Autorizó Marisol/);

      await open(voids);
      const gone = voids.getByTestId('corte-case');
      await expect(gone).toContainText(`1 ${drink}`);
      // #1970: in the open order's words
      await expect(gone).toContainText('Se acabó · No se preparó');
      await expect(gone).toContainText(/\d{2}:\d{2} · Anuló Ana · Autorizó Marisol/);

      await open(remakes);
      const again = remakes.getByTestId('corte-case');
      await expect(again).toContainText(`1 ${food}`);
      await expect(again).toContainText('Cambio: Sin cebolla');
      await expect(again).toContainText(/Pidió Ana \d{2}:\d{2}/);
      expect(taps).toBe(3);
      await cases.screenshot({ path: info.outputPath('open-groups.png') });

      // The corte below keeps the totals and the new count, not the rows twice.
      const paper = page.getByTestId('cash-ticket');
      await expect(paper).toContainText(/Cobros revertidos \(1\)\s+\$45\.00/);
      await expect(paper).not.toContainText('Revirtió');
    } finally {
      for (const id of ids) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});
