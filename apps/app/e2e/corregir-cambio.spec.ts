import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1810 (proposed, recommended default "corregir-cambio"): "Corregir cambio" on a paid cash sale,
 * against the mock API. Beto (PIN 2222) opens a $500.00 drawer, sells one $45.00 Cerveza in
 * Venta rápida and takes $100.00: the tablet says "Da de cambio $55.00", he gives only $5.00. On
 * the paid bill he taps "Corregir cambio", types 5 and taps "El cliente se fue" (3 taps, no PIN: he
 * took the payment); the drawer then expects $595.00 and the corte says "Cuadra" and lists the
 * correction. Every test makes its own dish and tablet; what it sells stays on the tablet
 * (`keepSalesOnTablet`) and the dish it made is deleted when the test ends.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
  }
});

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

/** A $45.00 Cerveza of this test's own; returns its name. */
async function makeBeer(page: Page): Promise<string> {
  const name = unique('Cerveza');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const created = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4500 },
  });
  expect(created.ok()).toBe(true);
  made.push(((await created.json()) as { id: string }).id);
  return name;
}

/** Beto's tablet, on Caja with no shift open. */
async function onCaja(page: Page): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
}

async function openShift(page: Page, float: string): Promise<void> {
  await page.getByLabel('Fondo de caja').fill(float);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
}

/**
 * Venta rápida: one $45.00 `beer`, paid with a $100.00 bill ($55.00 of change is due); ends on
 * the paid bill.
 */
async function sellBeerFor100(page: Page, beer: string): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(beer);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(beer) }));
  await expect(page.getByTestId('order-total')).toHaveText('$45.00');
  await ticket(page)
    .getByRole('button', { name: /^Cobrar/ })
    .click();
  await expect(pay(page)).toBeVisible();
  await pay(page).getByRole('radio', { name: 'Efectivo' }).check();
  await pay(page).getByRole('button', { name: '$100.00', exact: true }).click();
  await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $55.00');
  await page
    .getByRole('dialog', { name: 'Cobrado' })
    .getByRole('button', { name: 'Listo' })
    .click();
  await expect(pay(page)).toHaveCount(0);
  await page.getByTestId('closed-checks').locator('.pos-card').first().click();
  await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
}

test.describe('Corregir cambio (#1810)', () => {
  test('the guest comes back for the rest: a second correction undoes the first', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await onCaja(page);
    await openShift(page, '500');
    await sellBeerFor100(page, await makeBeer(page));
    const sheet = page.getByRole('dialog', { name: 'Corregir cambio' });

    // he gave $5.00 and the guest left
    await page.getByRole('button', { name: 'Corregir cambio' }).click();
    await sheet.getByLabel('¿Cuánto cambio diste?').fill('5');
    await sheet.getByRole('button', { name: 'El cliente se fue' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('payment-change-fix')).toHaveText('Cambio corregido: dio $5.00');

    // the guest came back and got the other $50.00: the full change replaces the correction
    await page.getByRole('button', { name: 'Corregir cambio' }).click();
    await expect(sheet.getByTestId('fix-change-standing')).toHaveText(
      'Cambio corregido: dio $5.00',
    );
    await sheet.getByLabel('¿Cuánto cambio diste?').fill('55');
    await expect(sheet.getByTestId('fix-change-note')).toHaveText('El cambio está bien.');
    await sheet.getByRole('button', { name: 'Guardar' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('payment-change-fix')).toHaveText('Cambio corregido: dio $55.00');

    // the drawer expects what a right change left: $500 + $45
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByTestId('cash-fix-row')).toContainText('$0.00');
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('1');
    await count.getByLabel('Cuántos $20.00').fill('2');
    await count.getByLabel('Cuántos $5.00').fill('1');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-expected')).toHaveText('$545.00');
    await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
  });

  test('the change really given is recorded on the paid bill and the corte cuadra', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await onCaja(page);
    await openShift(page, '500');
    await sellBeerFor100(page, await makeBeer(page));

    // The paid bill: 3 taps, no PIN
    await expect(page.getByTestId('payment-change-fix')).toHaveCount(0);
    let taps = 0;
    await page.getByRole('button', { name: 'Corregir cambio' }).click();
    taps += 1;
    const sheet = page.getByRole('dialog', { name: 'Corregir cambio' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('fix-change-paid')).toHaveText('Pagó $100.00 · Cambio $55.00');
    await sheet.getByLabel('¿Cuánto cambio diste?').fill('5');
    taps += 1;
    await expect(sheet.getByTestId('fix-change-note')).toHaveText(
      'Faltan $50.00 de cambio al cliente.',
    );
    await sheet.getByRole('button', { name: 'El cliente se fue' }).click();
    taps += 1;
    await expect(sheet).toHaveCount(0);
    expect(taps).toBeLessThanOrEqual(3);
    await expect(page.getByTestId('payment-change-fix')).toHaveText('Cambio corregido: dio $5.00');
    // the payment itself is untouched (#1787: its change reads on the payment's own line)
    await expect(page.getByTestId('payment-line')).toContainText('cambio $55.00');

    // Caja lists it; the close counts $595.00 ($500 + $50 + 2 x $20 + $5) and the corte cuadra
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByTestId('cash-fix-row')).toHaveCount(1);
    await expect(page.getByTestId('cash-fix-row')).toContainText('Cambio corregido');
    await expect(page.getByTestId('cash-fix-row')).toContainText('+$50.00');
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('1');
    await count.getByLabel('Cuántos $50.00').fill('1');
    await count.getByLabel('Cuántos $20.00').fill('2');
    await count.getByLabel('Cuántos $5.00').fill('1');
    await expect(page.getByTestId('counted-total')).toContainText('$595.00');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-expected')).toHaveText('$595.00');
    await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
    const corte = page.getByTestId('cash-ticket');
    await expect(corte).toContainText('Cambio corregido');
    await expect(corte).toContainText('+$50.00');
    await expect(corte).toContainText('cambio $55.00, dio $5.00');
  });

  test('under the reason Cambio, a cash out points to Corregir cambio', async ({ page }) => {
    await onCaja(page);
    await openShift(page, '500');
    await page.getByRole('button', { name: 'Salida de efectivo' }).click();
    const sheet = page.getByRole('dialog', { name: 'Salida de efectivo' });
    await expect(sheet).toBeVisible();
    const reason = sheet.getByLabel('Motivo');
    await expect(reason.locator('option').nth(1)).toBeAttached(); // the location's reasons came
    // another reason says nothing
    await reason.selectOption({ label: 'Pago a proveedor' });
    await expect(sheet.getByTestId('change-fix-hint')).toHaveCount(0);
    await reason.selectOption({ label: 'Cambio' });
    const hint = sheet.getByTestId('change-fix-hint');
    await expect(hint).toContainText(
      '¿Diste cambio de más o de menos? Usa «Corregir cambio» en la venta.',
    );
    // no sale yet in this drawer: the button says so
    await hint.getByRole('button', { name: 'Corregir cambio' }).click();
    await expect(hint).toContainText('Todavía no hay ventas en efectivo en este turno.');
  });
});
