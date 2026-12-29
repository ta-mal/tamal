import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, giveOwnTable, openPay, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2105 (proposed, recommended default "dolares"): US dollars at the day's rate. Marisol, the
 * manager, sets the rate on Caja; a bill of $272.50 is paid US$10.00 (= $172.50 at 17.25) and
 * the rest in pesos; the close counts the dollars apart and the corte prints "DÓLARES EN CAJA".
 * The rate belongs to the location on the shared mock, so the test turns it off again at the end;
 * the tablet keeps its sales (`keepSalesOnTablet`), its own table and its own dish.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

test.describe('dollars at the day’s rate (TM-2105)', () => {
  let rateUrl: string | null = null;

  test.afterEach(async ({ page }) => {
    if (rateUrl === null) return;
    const off = await page.request.put(rateUrl, { headers: OWNER, data: { rate: null } });
    expect(off.ok()).toBe(true);
  });

  test('the manager sets the rate, a bill is paid partly in dollars, and the corte counts them apart', async ({
    page,
  }) => {
    rateUrl = `${await locationUrl(page)}/dollar-rate`;
    const own = await giveOwnTable(page);
    const dish = unique('Molcajete');
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish, category_id: first.id, price: 27250 },
    });
    expect(made.ok()).toBe(true);

    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
    await page.getByLabel('Fondo de caja').fill('1000');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();

    // the rate: "Fijar", type it, "Guardar" (her own session: no PIN)
    const rateRow = page.getByTestId('cash-dollar-rate');
    await expect(rateRow).toContainText('Sin fijar');
    await rateRow.getByRole('button', { name: 'Fijar' }).click();
    const pad = page.getByRole('dialog', { name: 'Tipo de cambio del dólar' });
    await pad.getByLabel('¿Cuántos pesos por dólar?').fill('17.25');
    await pad.getByRole('button', { name: 'Guardar' }).click();
    await expect(pad).toBeHidden();
    await expect(page.getByTestId('dollar-rate-saved')).toHaveText(
      'Listo: el dólar hoy vale $17.25.',
    );
    await expect(rateRow).toContainText('$17.25');

    // the bill: US$10.00 covers $172.50 of $272.50, the rest is pesos
    await navigation(page).getByRole('button', { name: 'Mesas' }).click();
    await table(page, own).click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$272.50');
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByRole('radio', { name: 'Dólares' }).check();
    await expect(pay.getByTestId('usd-rate')).toContainText('17.25');
    await pay.getByLabel('Paga en dólares con').fill('10');
    await expect(pay.getByTestId('usd-worth')).toHaveText(
      'US$10.00 = $172.50 al tipo de cambio 17.25',
    );
    await pay.getByRole('button', { name: 'Cobrar $172.50' }).click();
    const done = page.getByRole('dialog', { name: 'Cobrado' });
    await expect(page.getByTestId('paid-usd')).toHaveText('Pagó con US$10.00 (17.25)');
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $100.00');
    await done.getByRole('button', { name: 'Cobrar el resto' }).click();
    await expect(pay.getByRole('radio', { name: 'Efectivo' })).toBeChecked();
    await pay.getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    // no printer here: the sheet says the receipt did not print and waits for Listo
    await done.getByRole('button', { name: 'Listo' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // the close: pesos $1,100.00 (float + $100.00), dollars US$10.00, counted apart
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
    await expect(counting).toBeVisible();
    await expect(counting).not.toContainText('US$10.00');
    await counting.getByLabel('Cuántos $500.00').fill('2');
    await counting.getByLabel('Cuántos $100.00').fill('1');
    await counting.getByLabel('Dólares (US$)').fill('10');
    await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-expected')).toHaveText('$1,100.00');
    await expect(page.getByTestId('result-usd-expected')).toHaveText('US$10.00');
    await expect(page.getByTestId('result-usd-counted')).toHaveText('US$10.00');
    await expect(page.getByTestId('result-usd-difference')).toHaveText('Cuadra');
    const ticket = page.getByTestId('cash-ticket');
    await expect(ticket).toContainText('DÓLARES EN CAJA');
    await expect(ticket).toContainText(/Dólares esperados\s+US\$10\.00/);
    await expect(ticket).toContainText(/Dólares contados\s+US\$10\.00/);
  });
});
