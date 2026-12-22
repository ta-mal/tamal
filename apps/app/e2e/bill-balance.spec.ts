import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';

/**
 * #1262: the bill on screen says which table, and after a part payment what is paid and what is
 * left, the same figure Cobrar asks ("Falta cobrar"). Against the shared mock: the dish and the
 * table are this test's own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

test('after paying part 1 of 3, the whole bill names the table and says paid and left as Cobrar does', async ({
  page,
}) => {
  const label = await giveOwnTable(page);
  const name = unique('Banquete');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 100000 },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await page.getByRole('button', { name: 'Dividir cuenta' }).click();
  await page
    .getByRole('dialog', { name: 'Dividir cuenta' })
    .getByRole('button', { name: '3 partes' })
    .click();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Recibido').fill('400');
  await pay.getByRole('button', { name: 'Cobrar $333.34' }).click();
  const left = await page.getByTestId('pay-left').innerText();
  expect(left).toBe('Falta cobrar $666.66');
  await page.getByRole('button', { name: 'Listo' }).click();

  await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
  await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
  const bill = page.getByRole('dialog', { name: 'Cuenta', exact: true });
  await expect(bill).toContainText(`Mesa ${label}`);
  await expect(bill.getByTestId('bill-total')).toHaveText('$1,000.00');
  await expect(bill.getByTestId('bill-paid')).toHaveText('$333.34');
  // The bill's "Por pagar" is the figure Cobrar called "Falta cobrar".
  await expect(bill.getByTestId('bill-due')).toHaveText(left.replace('Falta cobrar ', ''));
});
