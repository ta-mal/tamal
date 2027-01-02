import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * TM-2129 (waiter loop r123): the owner raises a dish's price while a waiter's line of it is
 * unsent. Once the tablet has the new menu the unsent line shows the new price, the order says so
 * once, and Enviar sends it at that price. The mock is shared: the dish is this test's own, made
 * and archived here, so no other test's prices move; the table and the tablet are its own too.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

async function ownDish(page: Page): Promise<{ id: string; name: string }> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Cerveza ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4500 },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name };
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

test('a price rise reaches the unsent line, is told once, and Enviar sends the new price', async ({
  page,
}) => {
  const label = await giveOwnTable(page);
  const dish = await ownDish(page);
  try {
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
      .click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
    const tile = menu.getByRole('button', { name: new RegExp(dish.name) });
    await tapDish(tile);
    await tapDish(tile);
    const unsent = ticket(page).locator('.pos-tline:not(.is-sent)');
    await expect(unsent).toHaveCount(1);
    await expect(unsent.first()).toContainText('$90.00');

    const raised = await page.request.patch(`/v1/menu/items/${dish.id}`, {
      headers: OWNER,
      data: { price: 5500 },
    });
    expect(raised.ok()).toBe(true);

    await expect(page.getByTestId('price-notice')).toHaveText(
      `${dish.name} ahora cuesta $55.00. Se actualizó 1 línea sin enviar.`,
    );
    await expect(unsent).toHaveCount(1);
    await expect(unsent.first()).toContainText('2 ×');
    await expect(unsent.first()).toContainText('$110.00');

    await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
    const sent = ticket(page).locator('.pos-tline.is-sent');
    await expect(sent).toHaveCount(1);
    await expect(sent.first()).toContainText('$110.00');
  } finally {
    await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
  }
});
