import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';

/**
 * #2206 ("dividir-sigue", proposed): Dividir el pago remembers its first divisor. $100.00 split
 * in 3 at Cobrar: the first guest pays $33.34 with "Entre 3"; the sheet then opens, also after a
 * reload of the tablet, on "Faltan 2 de 3 personas · $33.33 c/u" already chosen, and the three
 * payments add up to the bill exactly. The mock is shared and never reset: the dish has a name no
 * other run uses, the sales stay on this tablet, and the test sells on a table of its own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

test('Entre 3 on $100.00: the next two guests are offered $33.33 each and it sums exactly', async ({
  page,
}) => {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Botana ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 10000 },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$100.00');

  // Guest 1: every chip says what it charges; "Entre 3" takes the extra centavo.
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = sheet(page);
  await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('100.00');
  await expect(pay.getByTestId('divide-left')).toHaveCount(0);
  await expect(pay.getByRole('button', { name: 'Entre 2' })).toContainText('$50.00');
  await expect(pay.getByRole('button', { name: 'Entre 3' })).toContainText('$33.34');
  await expect(pay.getByRole('button', { name: 'Entre 4' })).toContainText('$25.00');
  await pay.getByRole('button', { name: 'Entre 3' }).click();
  await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('33.34');
  await pay.getByRole('button', { name: 'Cobrar $33.34' }).click();
  await expect(page.getByTestId('pay-left')).toHaveText(/Falta cobrar \$66\.66/);
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByTestId('order-due')).toHaveText('$66.66');

  // The split is read from the payment itself: it survives a reload of the tablet.
  await page.reload();
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await expect(page.getByTestId('order-due')).toHaveText('$66.66');

  // Guest 2: the remembered share is already chosen; "Entre 3" now shows a third of the rest.
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const left = pay.getByTestId('divide-left');
  await expect(left).toHaveText('Faltan 2 de 3 personas · $33.33 c/u');
  await expect(left).toHaveAttribute('aria-pressed', 'true');
  await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('33.33');
  await expect(pay.getByRole('button', { name: 'Entre 3' })).toContainText('$22.22');
  await pay.getByRole('button', { name: 'Cobrar $33.33' }).click();
  await expect(page.getByTestId('pay-left')).toHaveText(/Falta cobrar \$33\.33/);

  // Guest 3: the last share, which is exactly what is left.
  await page.getByRole('button', { name: 'Cobrar el resto' }).click();
  await expect(pay.getByTestId('divide-left')).toHaveText('Falta 1 de 3 personas · $33.33');
  await expect(pay.getByLabel('Monto a cobrar')).toHaveValue('33.33');
  await pay.getByRole('button', { name: 'Cobrar $33.33' }).click();
  // $33.34 + $33.33 + $33.33 = $100.00: nothing left, nothing over.
  await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(table(page, label)).toContainText('Libre');
});
