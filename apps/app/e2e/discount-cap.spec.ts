import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish, typePin } from './helpers';

/**
 * TM-2111 (proposed, recommended default "tope-descuento", waiter loop r118), against the mock
 * API: Ana asks 50 % off a $90.00 bill and Marisol's PIN allows "50 % = $45.00 sobre lo pedido
 * ahora". A dish rung later leaves the discount at $45.00 and the foot says "Descuento hasta $45.00 ·
 * Pedir PIN para ampliar"; one tap and Marisol's PIN widen it to $150.00. The mock is shared and
 * never reset: the test makes its own dishes, sells on a table of its own and keeps what it sells
 * on its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Descuento / });

async function makeDish(page: Page, price: number, made: string[]): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no category.');
  const name = unique('Cerveza');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

async function ring(page: Page, name: string): Promise<void> {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(ticket(page).getByRole('button', { name: `Descuento en ${name}` })).toHaveCount(1);
}

test('a whole-bill 50 % allowed at $45.00 stays there when a dish is added, until a new PIN', async ({
  page,
}) => {
  const made: string[] = [];
  try {
    const label = await giveOwnTable(page);
    const first = await makeDish(page, 4500, made);
    const second = await makeDish(page, 4500, made);
    const later = await makeDish(page, 21000, made);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
      })
      .click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    await ring(page, first);
    await ring(page, second);
    await expect(page.getByTestId('order-total')).toHaveText('$90.00');

    await ticket(page).getByRole('button', { name: 'Descuento a la cuenta' }).click();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByRole('button', { name: '50 %' }).click();
    await sheet(page).getByRole('radio', { name: 'Promoción' }).click();
    await expect(sheet(page).getByTestId('discount-preview')).toHaveText(
      '50 % = $45.00 sobre lo pedido ahora · quedaría en $45.00',
    );
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId('order-discount')).toHaveText('−$45.00');
    await expect(page.getByTestId('order-total')).toHaveText('$45.00');
    await expect(page.getByTestId('discount-cap')).toHaveCount(0);

    // A dish after the PIN: the discount stays at what Marisol allowed, and the foot says so.
    await ring(page, later);
    await expect(page.getByTestId('order-total')).toHaveText('$255.00');
    await expect(page.getByTestId('order-discount')).toHaveText('−$45.00');
    const cap = page.getByTestId('discount-cap');
    await expect(cap).toContainText('Descuento hasta $45.00');

    // One tap asks Marisol again, at what 50 % is worth now.
    await cap.getByRole('button', { name: 'Pedir PIN para ampliar' }).click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByTestId('discount-preview')).toHaveText(
      '50 % = $150.00 sobre lo pedido ahora · quedaría en $150.00',
    );
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId('order-discount')).toHaveText('−$150.00');
    await expect(page.getByTestId('order-total')).toHaveText('$150.00');
    await expect(page.getByTestId('discount-cap')).toHaveCount(0);
  } finally {
    // The mock is shared: the dishes this test added go with it.
    for (const id of made) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});
