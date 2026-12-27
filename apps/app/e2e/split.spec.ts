import { expect, type Page, test } from './base';
import {
  addedNoticeGone,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * Splitting the bill (#172), against the mock API: a $1,000.00 table in 3 equal parts
 * ($333.34, $333.33, $333.33), paying one part and leaving the others open, and a split by dish.
 * The mock is shared and never reset: every dish has a name no other run uses and every test
 * sells on a table of its own (`giveOwnTable`).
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
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const splitSheet = (page: Page) => page.getByRole('dialog', { name: 'Dividir cuenta' });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });

async function orderOf(page: Page, dishes: { name: string; price: number }[]): Promise<string> {
  const label = await giveOwnTable(page);
  for (const dish of dishes) await makeDish(page, dish.name, dish.price);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  for (const dish of dishes) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish.name) }));
  }
  // TM-1708: "Dividir cuenta" sits below the ticket's lines, so a dish that lands, or its notice
  // that comes and goes (it takes a band at the top of the lines), moves the button. A tap whose
  // press and release fall on either side of that move opens nothing (main CI run 52090308880,
  // Firefox). The last dish's notice shows only once every dish landed: wait for it to go.
  const last = dishes.at(-1);
  if (last !== undefined) await addedNoticeGone(page, last.name);
  return label;
}

test.describe('split the bill (#172)', () => {
  test('$1,000.00 in 3 equal parts gives $333.34, $333.33 and $333.33; paying part 1 leaves 2 and 3 open', async ({
    page,
  }) => {
    await orderOf(page, [{ name: unique('Banquete'), price: 100000 }]);
    await expect(page.getByTestId('order-total')).toHaveText('$1,000.00');

    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = splitSheet(page);
    // #1165: tapping the number splits; there is no "Dividir" to press after it.
    await sheet.getByRole('button', { name: '3 partes' }).click();

    await expect(checks(page).getByRole('listitem')).toHaveText([
      /Parte 1 de 3 · \$333\.34 · Por cobrar/,
      /Parte 2 de 3 · \$333\.33 · Por cobrar/,
      /Parte 3 de 3 · \$333\.33 · Por cobrar/,
    ]);

    // #1148: the part's bill on screen says "Parte 1 de 3", its own total and the table's.
    await checks(page).getByRole('button', { name: 'Imprimir' }).first().click();
    // #1214: the dish is not sent, so the bill asks first.
    await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
    const bill = page.getByRole('dialog', { name: 'Parte 1 de 3', exact: true });
    await expect(bill.getByTestId('bill-total')).toHaveText('$333.34');
    await expect(bill.getByTestId('bill-table-total')).toContainText('Total de la mesa$1,000.00');
    await bill.getByRole('button', { name: 'Listo' }).click();

    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await expect(pay).toContainText('Por cobrar $333.34');
    await pay.getByLabel('Recibido').fill('400');
    await pay.getByRole('button', { name: 'Cobrar $333.34' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $666.66');
    await page.getByRole('button', { name: 'Listo' }).click();

    await expect(checks(page).getByRole('listitem')).toHaveText([
      /Parte 1 de 3 · \$333\.34 · Pagada/,
      /Parte 2 de 3 · \$333\.33 · Por cobrar/,
      /Parte 3 de 3 · \$333\.33 · Por cobrar/,
    ]);
    // A payment exists: the split can no longer change, and the button says so (#1054).
    await expect(page.getByRole('button', { name: 'Cambiar división' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Ver división' }).click();
    await expect(splitSheet(page)).toContainText('Ya hay un cobro en esta mesa');
  });

  test('Otro opens the stepper: 7 parts show their amounts and Dividir saves them (#1165)', async ({
    page,
  }) => {
    await orderOf(page, [{ name: unique('Banquete'), price: 70000 }]);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = splitSheet(page);
    await sheet.getByRole('button', { name: 'Otro' }).click();
    // Otro starts at 7.
    await expect(sheet.getByRole('list', { name: 'Cuentas' }).getByRole('listitem')).toHaveCount(7);
    await sheet.getByRole('button', { name: 'Dividir', exact: true }).click();
    await expect(checks(page).getByRole('listitem')).toHaveCount(7);
    await expect(checks(page).getByRole('listitem').first()).toContainText('Parte 1 de 7');
  });

  test('tapping the number it is already split in changes nothing and closes the sheet (#1165)', async ({
    page,
  }) => {
    await orderOf(page, [{ name: unique('Banquete'), price: 10000 }]);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    await splitSheet(page).getByRole('button', { name: '2 partes' }).click();
    await expect(checks(page).getByRole('listitem')).toHaveCount(2);
    await page.getByRole('button', { name: 'Cambiar división' }).click();
    const sheet = splitSheet(page);
    await expect(sheet.getByRole('button', { name: '2 partes' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByRole('button', { name: '2 partes' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(checks(page).getByRole('listitem')).toHaveCount(2);
  });

  test('by dish: each check has its own dishes and total, and each can be printed', async ({
    page,
  }) => {
    const tacos = unique('Tacos');
    const jarra = unique('Jarra');
    await orderOf(page, [
      { name: tacos, price: 9000 },
      { name: jarra, price: 14000 },
    ]);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = splitSheet(page);
    await sheet.getByRole('radio', { name: 'Por platillo' }).click();
    // Both dishes start on check 1: check 2 has nothing yet.
    await expect(sheet).toContainText('La cuenta 2 no tiene ningún platillo.');
    await sheet
      .getByRole('radiogroup', { name: new RegExp(`Cuenta de .*${jarra}`) })
      .getByRole('radio', { name: 'Cuenta 2' })
      .click();
    await expect(sheet.getByRole('list', { name: 'Cuentas' }).getByRole('listitem')).toHaveText([
      /Cuenta 1\s*\$90\.00/,
      /Cuenta 2\s*\$140\.00/,
    ]);
    await sheet.getByRole('button', { name: 'Dividir', exact: true }).click();
    await expect(checks(page).getByRole('listitem')).toHaveText([
      /Cuenta 1 de 2 · \$90\.00 · Por cobrar/,
      /Cuenta 2 de 2 · \$140\.00 · Por cobrar/,
    ]);
    // With no printer on the tablet the answer is that there is none, never a silent success.
    await checks(page).getByRole('button', { name: 'Imprimir' }).first().click();
    await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
    // #1131: the bill opens on screen as well, with the same answer.
    await expect(page.getByTestId('bill-sheet').locator('.pos-send-note')).toContainText(
      /Cuenta 1 impresa|impresora/,
    );
  });
});
