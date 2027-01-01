import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';

/**
 * #2213 (proposed, recommended default, waiter loop r145): in Cobrar, the tip chip "Otra" puts
 * the cursor in its field at once, as "Otro monto" does for the amount, so the keyboard comes up
 * in one tap. The mock is shared and never reset: the test makes its own dish and table.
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

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

test('tapping the tip chip "Otra" focuses its field, and typing goes in', async ({ page }) => {
  const label = await giveOwnTable(page);
  const name = unique('Cabrito');
  await makeDish(page, name, 20000);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$200.00');
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));

  await sheet(page).getByRole('button', { name: 'Otra', exact: true }).click();
  const tip = sheet(page).getByLabel('Monto de la propina');
  await expect(tip).toBeFocused();
  await expect(tip).toHaveAttribute('placeholder', 'Monto de propina');
  await page.keyboard.type('20');
  await expect(tip).toHaveValue('20');
});
