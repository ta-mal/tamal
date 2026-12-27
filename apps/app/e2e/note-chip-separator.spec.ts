import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-1796: text typed after a quick-note chip joins it with ", ": the note is "Sin cebolla,
 * término medio", on the order line and on the kitchen's ticket, never "Sin cebollatérmino
 * medio". Against the mock API; the sale is kept on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
}

test('a chip, typed text and Guardar: the kitchen ticket reads "Sin cebolla, término medio"', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const label = await giveOwnTable(page);
  const dish = unique('Alambre');
  await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');

  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await orderOpened(page);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));

  const order = page.getByRole('region', { name: 'Pedido', exact: true });
  await order.getByRole('button', { name: `Cambiar ${dish}` }).click();
  const sheet = page.getByRole('dialog', { name: dish });
  await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
  const note = sheet.getByPlaceholder('Otra indicación');
  await expect(note).toHaveValue('Sin cebolla, ');
  await note.click(); // a tap on the field puts the caret after the text, as a waiter's does
  await note.pressSequentially('término medio');
  await expect(note).toHaveValue('Sin cebolla, término medio');
  await sheet.getByRole('button', { name: /^Guardar/ }).click();
  await expect(sheet).toBeHidden();
  await expect(order).toContainText('Sin cebolla, término medio');
  await expect(order).not.toContainText('cebollatérmino');

  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  await lockTablet(page);

  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  const ticket = page.getByTestId('cocina-ticket').filter({ hasText: dish });
  await expect(ticket).toHaveCount(1);
  await expect(ticket).toContainText('Sin cebolla, término medio');
});
