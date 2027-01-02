import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';

/**
 * #2349 (waiter loop r178): a guest pays one card for part of the bill. "Monto a cobrar" comes
 * filled with what is owed; tapping it selects it all, as "Otro monto" does, so typing 50 replaces
 * it (never 5080.00), and an amount over what is owed says so under the field. $80.00 on a table
 * of its own: $50.00 by card, then $30.00 by card, on the tablet's 1024x768. The mock is shared
 * and never reset: the dish has a name no other run uses and the sales stay on this tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true });

test('tapping the filled amount and typing 50 charges $50.00, then $30.00, both by card', async ({
  page,
}) => {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Gringa ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 8000 },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$80.00');

  // Card A: tap the field as any waiter does. Too much first says what is owed, in words.
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = sheet(page);
  const amount = pay.getByLabel('Monto a cobrar');
  await expect(amount).toHaveValue('80.00');
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await amount.click();
  await page.keyboard.type('90');
  await expect(amount).toHaveValue('90');
  await expect(pay.getByTestId('amount-reason')).toHaveText('Son $80.00 por cobrar');
  await expect(pay.getByRole('button', { name: 'Cobrar $90.00' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await amount.blur();
  await amount.click();
  await page.keyboard.type('50');
  await expect(amount).toHaveValue('50');
  await expect(pay.getByTestId('amount-reason')).toHaveCount(0);
  await pay.getByRole('button', { name: 'Cobrar $50.00' }).click();
  await expect(page.getByTestId('pay-left')).toHaveText(/Falta cobrar \$30\.00/);

  // Card B: the rest, with a finger's tap on the filled field.
  await page.getByRole('button', { name: 'Cobrar el resto' }).click();
  await expect(amount).toHaveValue('30.00');
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await amount.tap();
  await page.keyboard.type('30');
  await expect(amount).toHaveValue('30');
  await pay.getByRole('button', { name: 'Cobrar $30.00' }).click();
  await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(table(page, label)).toContainText('Libre');
});
