import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * TM-2140 (proposed, recommended default; waiter loop r127): the tablet's system Back gesture
 * (browser history back) steps back inside the POS. From an order it does what "Volver a las
 * mesas" does, the question about dishes nobody sent included; an open sheet closes first; on
 * Mesas the first Back says "Toca Atrás otra vez para salir" and a second one leaves. Against the
 * shared mock: every dish and test has its own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const question = (page: Page) => page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
const hint = (page: Page) =>
  page.getByTestId('exit-hint').getByText('Toca Atrás otra vez para salir');

/** A tablet signed in as Beto, on its own table with one dish added and not sent. */
async function unsentOrder(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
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
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  return label;
}

test.describe('the system Back (TM-2140)', () => {
  test('from an order it asks about the unsent dish, as "Volver a las mesas" does', async ({
    page,
  }) => {
    await unsentOrder(page);
    await page.goBack();
    await expect(question(page)).toBeVisible();
    // The app is still here: Back never left it.
    expect(page.url()).not.toBe('about:blank');
    await question(page).getByRole('button', { name: 'Dejar sin enviar' }).click();
    await expect(ticket(page)).toHaveCount(0);
    await expect(page.locator('.pos-table').first()).toBeVisible();
  });

  test('an open sheet closes first, and the order stays', async ({ page }) => {
    await unsentOrder(page);
    await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
    await expect(question(page)).toBeVisible();
    await page.goBack();
    await expect(question(page)).toHaveCount(0);
    await expect(ticket(page)).toBeVisible();
    expect(page.url()).not.toBe('about:blank');
  });

  test('the "Bloquear" question closes first too, and the order stays', async ({ page }) => {
    await unsentOrder(page);
    await page.getByRole('button', { name: 'Bloquear' }).click();
    await expect(page.getByTestId('leave-sheet')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('leave-sheet')).toBeHidden();
    await expect(ticket(page)).toBeVisible();
    await expect(question(page)).toHaveCount(0);
  });

  test('on Mesas the first Back hints and a second one in a row leaves', async ({ page }) => {
    await giveOwnTable(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await expect(page.locator('.pos-table').first()).toBeVisible();
    await page.goBack();
    await expect(hint(page)).toBeVisible();
    expect(page.url()).not.toBe('about:blank');
    await page.goBack();
    await expect.poll(() => page.url()).toBe('about:blank');
  });
});
