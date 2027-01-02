import { expect, type Page, test } from './base';
import {
  closeSheet,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { hiddenPadKeys } from './pin-reach';

/**
 * TM-2117 (proposed, recommended default, waiter loop r120): Cambiar on a dish with a discount.
 * Ana's dish has 20 % off that Marisol allowed; a note keeps it with no PIN, one more asks
 * Marisol's PIN once, in the same sheet, and the same 20 % comes off the new price. The mock is
 * shared and never reset: this test makes its own dish, sells on a table of its own and keeps
 * what it sells on its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

async function makeDish(page: Page, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no category.');
  const name = `Tacos ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

test('Cambiar on a discounted dish keeps the discount: no PIN at the same price, one PIN at a new one', async ({
  page,
}) => {
  const tableLabel = await giveOwnTable(page);
  const name = await makeDish(page, 6500);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${tableLabel}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${tableLabel}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(ticket(page).getByRole('button', { name: `Descuento en ${name}` })).toBeVisible();

  // 20 % Promoción, Marisol's PIN: $65.00 - $13.00.
  await ticket(page)
    .getByRole('button', { name: `Descuento en ${name}` })
    .click();
  const discount = page.getByRole('dialog', { name: /^Descuento / });
  await discount.getByRole('button', { name: '20 %' }).click();
  await discount.getByRole('radio', { name: 'Promoción' }).click();
  await discount.getByRole('radio', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(discount).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$52.00');

  // A note: the sheet says the discount, Guardar keeps it, nobody types a PIN.
  const sheet = page.getByRole('dialog', { name });
  await ticket(page)
    .getByRole('button', { name: `Cambiar ${name}` })
    .click();
  await expect(sheet.getByTestId('item-discount-kept')).toHaveText(
    'Tiene 20 % de descuento (Promoción)',
  );
  await sheet.getByPlaceholder('Otra indicación').fill('sin cebolla');
  await sheet.getByRole('button', { name: /^Guardar/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('order-total')).toHaveText('$52.00');
  await expect(ticket(page).getByTestId('line-discount')).toContainText(
    'Lo dio Ana · Autorizó Marisol',
  );

  // One more, then closed without saving: nothing changes.
  await ticket(page)
    .getByRole('button', { name: `Cambiar ${name}` })
    .click();
  await sheet.getByRole('button', { name: 'Más', exact: true }).click();
  await expect(sheet.getByRole('button', { name: 'Pedir PIN de gerente' })).toBeVisible();
  await closeSheet(sheet);
  await expect(page.getByTestId('order-total')).toHaveText('$52.00');

  // One more again: Guardar asks Marisol's PIN in the same sheet, once.
  await ticket(page)
    .getByRole('button', { name: `Cambiar ${name}` })
    .click();
  await sheet.getByRole('button', { name: 'Más', exact: true }).click();
  await sheet.getByRole('button', { name: 'Pedir PIN de gerente' }).click();
  const pad = sheet.getByTestId('item-discount-pin');
  await expect(pad).toBeVisible();
  await pad.getByRole('radio', { name: 'Marisol' }).click();
  await expect(pad).toContainText('su PIN para mantener el descuento con el nuevo precio.');
  // TM-2327: every key in reach of a finger, with no save button left under the pad.
  await expect.poll(() => hiddenPadKeys(page)).toEqual([]);
  await expect(sheet.getByRole('button', { name: 'Pedir PIN de gerente' })).toHaveCount(0);
  await typePin(page, '1111');

  await expect(sheet).toHaveCount(0);
  // 20 % of $130.00 = $26.00, one rounding: $104.00.
  await expect(page.getByTestId('order-total')).toHaveText('$104.00');
  await expect(page.getByTestId('order-discount')).toHaveText('−$26.00');
  const line = ticket(page).getByTestId('line-discount');
  await expect(line).toContainText('20 %');
  await expect(line).toContainText('Promoción');
  await expect(line).toContainText('Lo dio Ana · Autorizó Marisol');
  await expect(page.getByRole('alert')).toHaveCount(0);
});
