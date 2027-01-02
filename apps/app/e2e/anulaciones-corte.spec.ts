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
  typePin,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop round 90): after the
 * bill is paid and the shift closed, the manager still reads who voided what and who allowed it.
 * Marisol (manager, 1111) opens the drawer; Ana (waiter, 3333) rings a dish and a drink on her
 * table, sends them and takes the drink off with Marisol's PIN; Marisol charges the table by card
 * and closes the drawer. The closed bill keeps the drink struck through with who and why; the
 * corte's "Cancelaciones" row opens to "Anuló Ana · Autorizó Marisol" with the table, and its top
 * card says who closed; "Ventas de hoy" lists the same void from the server. A tablet, a table
 * and dishes of the test's own; the sales go to the shared mock, so the day's list is searched
 * for this test's drink, never counted.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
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

/** Ana sends both dishes and takes the drink off with Marisol's PIN: "Se capturó mal", not made. */
async function anaVoids(page: Page, label: string, food: string, drink: string): Promise<void> {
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
  // #2049: past the quick void's 90 s, so Ana's void is the manager's PIN path this test reads.
  await page.clock.fastForward(91_000);
  await ticket(page)
    .getByRole('button', { name: `Anular ${drink}` })
    .click();
  const voiding = page.getByRole('dialog', { name: /^Anular / });
  await expect(voiding).toBeVisible();
  await voiding.getByRole('radio', { name: 'Se capturó mal' }).click();
  await voiding.getByRole('radio', { name: 'No, no se preparó' }).click();
  await typePin(page, '1111');
  await expect(voiding).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$85.00');
  await lockTablet(page);
}

/** Marisol charges the table by card; the closed bill keeps the drink, struck through. */
async function marisolCharges(page: Page, label: string, drink: string): Promise<void> {
  await enter(page, 'Marisol', '1111');
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  const charge = ticket(page).getByRole('button', { name: /^Cobrar/ });
  await expect(charge).toBeVisible();
  await openPay(page, charge);
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await pay.getByRole('button', { name: /^Cobrar \$85\.00/ }).click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
  await floorDrawn(page);
  await page.getByTestId('closed-checks').locator('.pos-card', { hasText: label }).click();
  const bill = page.getByTestId('closed-account');
  await expect(bill.getByTestId('closed-total')).toHaveText('$85.00');
  const voids = bill.getByTestId('closed-voids');
  await expect(voids).toContainText('Anulados');
  await expect(voids.locator('s', { hasText: `1 ${drink}` })).toBeVisible();
  await expect(voids).toContainText(/\d{2}:\d{2} · Anuló Ana · Autorizó Marisol/);
  await expect(voids).toContainText('Se capturó mal · No se preparó');
  await expect(voids.locator('s', { hasText: '$45.00' })).toBeVisible();
}

test.describe('after payment the manager reads who voided what (#1970)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('the closed bill, the corte and Ventas de hoy say who voided and who allowed it', async ({
    page,
  }, info) => {
    test.setTimeout(300_000);
    const label = await giveOwnTable(page);
    const food = unique('Gringa');
    const drink = unique('Corona');
    const ids = [await makeDish(page, food, 8500), await makeDish(page, drink, 4500)];
    try {
      await page.clock.install();
      await pairByLink(page);
      await enter(page, 'Marisol', '1111');
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByLabel('Fondo de caja').fill('1000');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
      await lockTablet(page);

      await anaVoids(page, label, food, drink);
      await marisolCharges(page, label, drink);
      await page.screenshot({ path: info.outputPath('closed-bill.png') });

      // Marisol closes the drawer: the float, nothing else in cash (the table paid by card)
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
      await expect(counting).toBeVisible();
      await counting.getByLabel('Cuántos $500.00').fill('2');
      await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
      await expect(page.getByTestId('result-closed-by')).toHaveText(
        /^Cerró Marisol a las \d{2}:\d{2}$/,
      );

      // one tap on "Cancelaciones" opens each void with the table, who and who allowed it
      const group = page.getByTestId('corte-cases-voids');
      await expect(group.locator('summary')).toHaveText(/Cancelaciones\s*1\s*\$45\.00/);
      await group.locator('summary').click();
      const row = group.getByTestId('corte-case');
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(`1 ${drink} · ${label}`);
      await expect(row).toContainText(/\d{2}:\d{2} · Anuló Ana · Autorizó Marisol/);
      await expect(row).toContainText('Se capturó mal · No se preparó');
      await page.getByTestId('corte-cases').screenshot({ path: info.outputPath('corte.png') });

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
      const answer = page.waitForResponse((r) => r.url().includes('/v1/reports/voids'));
      await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
      expect((await answer).status()).toBe(200);
      await expect(page.getByTestId('today-updated')).toBeVisible();
      const today = page.getByTestId('today-voids');
      await expect(today.locator('summary')).toContainText('Cancelaciones');
      await today.locator('summary').click();
      const ours = today.getByTestId('corte-case').filter({ hasText: drink });
      await expect(ours).toHaveCount(1);
      await expect(ours).toContainText(`1 ${drink} · ${label}`);
      await expect(ours).toContainText(/\d{2}:\d{2} · Anuló Ana · Autorizó Marisol/);
      await expect(ours).toContainText('Se capturó mal · No se preparó');
      await expect(ours).toContainText('$45.00');
    } finally {
      for (const id of ids) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});
