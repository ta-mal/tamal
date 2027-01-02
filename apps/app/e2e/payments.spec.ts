import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';
import { listOrderIds } from './server-orders';
import { closeOwnShift, openOwnShift } from './own-shift';

/**
 * Paying an order (#173), against the mock API: cash with its change, a bill paid in parts and
 * with two methods, a tip, what is refused, and the payment reaching the server. The mock is
 * shared and never reset, so every dish has a name no other run uses, each test pairs a tablet
 * with its own database, and what a test sells stays on its tablet (`keepSalesOnTablet`) but in
 * the push test; every test sells on a table of its own (`giveOwnTable`, #775).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
/**
 * "Listo" of a check that just closed. The sheet's receipt note changes from "Imprimiendo el
 * recibo…" to its outcome (here: no printer) a moment after "Cuenta cerrada", and the centred
 * sheet moves when it does: a tap on "Listo" while it moves can land beside the button (#1172).
 * So the tap waits for the receipt to be settled.
 */
async function leaveClosed(page: Page): Promise<void> {
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
}
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

/**
 * A tablet on the order screen of a Salón table of its own (`giveOwnTable`, #775), with each dish
 * tapped once. Gives the table's label.
 */
async function orderOf(
  page: Page,
  dishes: { name: string; price: number }[],
  push = false,
  person: { name: string; pin: string } = { name: 'Beto', pin: '2222' },
): Promise<string> {
  const label = await giveOwnTable(page);
  for (const dish of dishes) await makeDish(page, dish.name, dish.price);
  if (!push) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, person.name, person.pin);
  // TM-2016: a tablet that pushes its sales takes cash into some open drawer of the location, the
  // latest opened unless it has its own, and the mock is shared: another test's open drawer
  // (pedido-de-app's) would count this test's $430.00. So a pushing tablet opens its own.
  if (push) await openOwnShift(page);
  await table(page, label).click();
  for (const dish of dishes) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish.name) }));
  }
  const total = dishes.reduce((sum, dish) => sum + dish.price, 0);
  await expect(page.getByTestId('order-total')).toHaveText(
    `$${(total / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
  );
  return label;
}

test.describe('payments (#173)', () => {
  test('a waiter has no Cobrar button: only a role with pos.pay takes payments (#727)', async ({
    page,
  }) => {
    await orderOf(page, [{ name: unique('Costilla'), price: 21000 }], false, {
      name: 'Ana',
      pin: '3333',
    });
    await expect(page.getByTestId('order-total')).toHaveText('$210.00');
    await expect(page.getByRole('button', { name: 'Cuenta', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Cobrar/ })).toHaveCount(0);
  });

  test('cash: $500.00 on a $430.00 check shows $70.00 of change and the check is paid', async ({
    page,
  }) => {
    const own = await orderOf(page, [{ name: unique('Parrillada'), price: 43000 }]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);
    await expect(pay).toContainText('Por cobrar $430.00');
    await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('430.00');

    await pay.getByLabel('Recibido').fill('500');
    await expect(page.getByTestId('change-preview')).toContainText('Cambio $70.00');
    await pay.getByRole('button', { name: 'Cobrar $430.00' }).click();

    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $70.00');
    await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
    // The last payment closes the check (#174): "Listo" goes back to the tables, table free.
    await leaveClosed(page);
    await expect(table(page, own)).toContainText('Libre');
  });

  test('Dividir el pago: Entre 3 fills a third, and a card works with no reference (D21, D22)', async ({
    page,
  }) => {
    const own = await orderOf(page, [{ name: unique('Cochinita'), price: 30000 }]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);
    await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('300.00');
    await pay.getByRole('button', { name: 'Entre 3' }).click();
    await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('100.00');
    await pay.getByRole('button', { name: 'Otro monto' }).click();
    await expect(pay.getByLabel('Monto a cobrar')).toBeFocused();
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    await expect(pay.getByLabel(/Últimos 4 dígitos/)).toHaveValue('');
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $200.00');

    await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await pay.getByRole('button', { name: 'Entre 2' }).click();
    await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('100.00');
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $100.00');
    await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
    await leaveClosed(page);
    await expect(table(page, own)).toContainText('Libre');
  });

  test('a $580.00 check: $300.00 cash, then $280.00 card with a $58.00 tip, closes at zero', async ({
    page,
  }) => {
    const own = await orderOf(page, [
      { name: unique('Molcajete'), price: 43000 },
      { name: unique('Costilla'), price: 15000 },
    ]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);
    await pay.getByLabel('Monto a cobrar').fill('300');
    await pay.getByLabel('Recibido').fill('300');
    await pay.getByRole('button', { name: 'Cobrar $300.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $280.00');
    await expect(page.getByTestId('change-due')).toHaveCount(0);

    await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('280.00');
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    // #2259: a preset is a percent of the whole bill ($580.00), said on the chip before it is chosen.
    await expect(pay.getByRole('button', { name: /^10%/ })).toContainText('$58.00');
    await pay.getByRole('button', { name: 'Otra', exact: true }).click();
    await pay.getByLabel('Monto de la propina').fill('58');
    await pay.getByLabel(/Últimos 4 dígitos/).fill('4242');
    await pay.getByRole('button', { name: 'Cobrar $338.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
    await leaveClosed(page);
    await expect(table(page, own)).toContainText('Libre');
  });

  test('#2259: $100.00 cash of $260.00, then the card at 15% adds $39.00, as the Cuenta says', async ({
    page,
  }) => {
    const own = await orderOf(page, [{ name: unique('Gringa'), price: 26000 }]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);
    await pay.getByLabel('Monto a cobrar').fill('100');
    await pay.getByRole('button', { name: 'Exacto' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $160.00');

    await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('160.00');
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    await expect(pay.getByRole('button', { name: /^15%/ })).toContainText('$39.00');
    await pay.getByRole('button', { name: /^15%/ }).click();
    await expect(pay.getByTestId('tip-base')).toHaveText('15% de la cuenta completa ($260.00)');
    await expect(pay.getByTestId('pay-sum')).toHaveText(
      'Cuenta $160.00 + Propina $39.00 = $199.00',
    );
    await pay.getByRole('button', { name: 'Cobrar $199.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
    await leaveClosed(page);
    await expect(table(page, own)).toContainText('Libre');
  });

  test('a typed tip is kept apart from the sale', async ({ page }) => {
    const own = await orderOf(page, [{ name: unique('Cabrito'), price: 20000 }]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);
    await pay.getByRole('button', { name: 'Otra', exact: true }).click();
    await pay.getByLabel('Monto de la propina').fill('25.50');
    await pay.getByLabel('Recibido').fill('300');
    await expect(page.getByTestId('change-preview')).toContainText('Cambio $74.50');
    await pay.getByRole('button', { name: 'Cobrar $225.50' }).click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $74.50');
    await leaveClosed(page);
    await expect(table(page, own)).toContainText('Libre');
  });

  test('says what to fix when the cash is short or the amount is too much', async ({ page }) => {
    await orderOf(page, [{ name: unique('Barbacoa'), price: 43000 }]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);

    await pay.getByLabel('Recibido').fill('400');
    // #1924: the greyed Cobrar says why on the spot, before anybody taps it.
    await expect(page.getByTestId('change-preview')).toHaveText('Faltan $30.00');
    // Not a dead button: it says what is wrong (aria-disabled, so a plain click waits for ever).
    await pay.getByRole('button', { name: 'Cobrar $430.00' }).click({ force: true });
    await expect(pay.getByRole('alert')).toHaveText('Faltan $30.00 para cubrir el cobro.');
    await expect(pay).toBeVisible();

    await pay.getByLabel('Recibido').fill('');
    await pay.getByLabel('Monto a cobrar').fill('430.01');
    // #2349: said under the field before any tap, and not again at the foot after one.
    await expect(pay.getByTestId('amount-reason')).toHaveText(
      'Son $430.00 por cobrar. Lo que te dieron va en Recibido.',
    );
    await pay.getByRole('button', { name: /^Cobrar/ }).click({ force: true });
    await expect(pay.getByTestId('amount-reason')).toBeVisible();
    await expect(pay.getByRole('alert')).toHaveCount(0);
    await pay.getByLabel('Monto a cobrar').fill('430');
    // A card number is never kept: only the last digits or a code.
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    await pay.getByLabel(/Últimos 4 dígitos/).fill('4242424242424242');
    await pay.getByRole('button', { name: /^Cobrar/ }).click({ force: true });
    await expect(pay.getByRole('alert')).toContainText('Nunca el número de la tarjeta');
    await expect(page.getByTestId('order-total')).toHaveText('$430.00');
    await expect(page.getByTestId('order-paid')).toHaveCount(0);
  });

  test('a transfer needs its tracking key; an other payment says what it was (#173)', async ({
    page,
  }) => {
    const own = await orderOf(page, [{ name: unique('Cecina'), price: 30000 }]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);
    await pay.getByLabel('Monto a cobrar').fill('200');
    // A reference belongs to its method: a card's digits do not carry over to a transfer.
    await pay.getByRole('radio', { name: 'Tarjeta' }).check();
    await pay.getByLabel(/Últimos 4 dígitos/).fill('4821');
    await pay.getByRole('radio', { name: 'Transferencia' }).check();
    await expect(pay.getByLabel('Clave de rastreo de la transferencia')).toHaveValue('');
    await pay.getByLabel('Clave de rastreo de la transferencia').fill('4242424242424242');
    await pay.getByRole('button', { name: /^Cobrar/ }).click({ force: true });
    await expect(pay.getByRole('alert')).toContainText('Nunca un número de tarjeta ni una CLABE');
    await pay.getByLabel('Clave de rastreo de la transferencia').fill('MBAN01002312140012');
    await pay.getByRole('button', { name: 'Cobrar $200.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $100.00');
    await expect(page.getByTestId('change-due')).toHaveCount(0);

    await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await pay.getByRole('radio', { name: 'Otro' }).check();
    await pay.getByLabel(/^Qué es/).fill('Vale 123');
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
    await leaveClosed(page);
    await expect(table(page, own)).toContainText('Libre');
  });

  test('the payment sheet passes the accessibility check', async ({ page }) => {
    await orderOf(page, [{ name: unique('Pozole'), price: 9000 }]);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    await expect(sheet(page)).toBeVisible();
    // Not while the sheet is still fading in: the colours are blended then.
    await expect(sheet(page)).toHaveCSS('opacity', '1');
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('the payment reaches the server with its order, once', async ({ page }) => {
    const name = unique('Tampiqueña');
    await orderOf(page, [{ name, price: 43000 }], true);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = sheet(page);
    await pay.getByLabel('Recibido').fill('500');
    await pay.getByRole('button', { name: 'Cobrar $430.00' }).click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $70.00');

    await expect
      .poll(
        async () => {
          const found: unknown[] = [];
          for (const id of await listOrderIds(page.request, OWNER, 'status=closed')) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const order = (await answer.json()) as {
              status?: string;
              lines?: { name: string }[];
              payments?: { method: string; amount: number; tendered: number; change: number }[];
            };
            if ((order.lines ?? []).some((line) => line.name === name)) {
              found.push(...(order.payments ?? []), { status: order.status });
            }
          }
          return found;
        },
        { timeout: 30_000, intervals: [1000] },
      )
      .toMatchObject([
        { method: 'cash', amount: 43000, tendered: 50000, change: 7000 },
        { status: 'closed' },
      ]);
    // Its own drawer expects its float and the sale, and is closed so it counts for no one else.
    await leaveClosed(page);
    // $50.00 float + the $430.00 sale, less the $70.00 of change
    await closeOwnShift(page, { '$500.00': '1' }, '$480.00');
  });
});
