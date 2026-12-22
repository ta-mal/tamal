import { expect, type Page } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { test } from './scoped';

/**
 * The sheet checks what the whole line charges and its net price, as the server does (#796,
 * proposed), against the mock. The dishes and the option group have names no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function startWithPromoFish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const group = await page.request.post('/v1/menu/modifier-groups', {
    headers: { ...OWNER, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      name: unique('Promo'),
      min_select: 0,
      max_select: 1,
      options: [{ name: 'Menos 40', price_delta: -4000, sort_order: 1 }],
    },
  });
  expect(group.ok()).toBe(true);
  const { id: groupId } = (await group.json()) as { id: string };
  const name = unique('Huachinango');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 9000, modifier_group_ids: [groupId] },
  });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  const marked = await page.request.patch(`/v1/menu/items/${id}`, {
    headers: OWNER,
    data: { open_price: true, min_price: 15000 },
  });
  expect(marked.ok()).toBe(true);

  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  return name;
}

const sheet = (page: Page) => page.getByRole('dialog');
const promo = (page: Page) => sheet(page).locator('label.pos-opt', { hasText: 'Menos 40' });

test.describe('the whole line of an open-price dish (#796)', () => {
  test('a price at the floor with a money-off option waits for a manager PIN', async ({ page }) => {
    await startWithPromoFish(page);
    await sheet(page).getByLabel('Precio', { exact: true }).fill('150');
    await expect(sheet(page)).not.toContainText('Un gerente puede autorizar');
    await promo(page).click();
    await expect(sheet(page)).toContainText(
      'Con las opciones, el precio queda bajo el mínimo de este platillo ($150.00).',
    );
    await expect(sheet(page).getByRole('button', { name: 'Pedir PIN de gerente' })).toBeVisible();
    // Without the option it is a plain add again.
    await promo(page).click();
    await expect(sheet(page).getByRole('button', { name: /^Agregar/ })).toBeVisible();
  });

  test('a line that would charge under 1 peso is refused, PIN or not', async ({ page }) => {
    await startWithPromoFish(page);
    await sheet(page).getByLabel('Precio', { exact: true }).fill('40.50');
    await promo(page).click();
    await sheet(page)
      .getByRole('button', { name: /Pedir PIN de gerente|^Agregar/ })
      .click();
    await expect(sheet(page)).toContainText('cobraría menos de $1.00');
    await expect(page.getByTestId('order-total')).not.toHaveText('$0.50');
  });
});
