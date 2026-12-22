import { expect, type Page, test } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * The 1 peso floor of an open-price dish (#788, proposed), against the mock: under it no dish
 * takes a price, and the tablet asks no manager PIN there. It rings a counter order (no table)
 * of a dish with a name no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, floor: number | null): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Huachinango');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 9000, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  const marked = await page.request.patch(`/v1/menu/items/${id}`, {
    headers: OWNER,
    data: { open_price: true, ...(floor === null ? {} : { min_price: floor }) },
  });
  expect(marked.ok()).toBe(true);
  return name;
}

async function openSheet(page: Page, floor: number | null): Promise<void> {
  const dish = await makeDish(page, floor);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
}

const sheet = (page: Page) => page.getByRole('dialog');

test.describe('the plain floor of an open-price dish (#788)', () => {
  test('a dish with no floor of its own refuses 99 centavos and asks no PIN', async ({ page }) => {
    await openSheet(page, null);
    await sheet(page).getByLabel('Precio', { exact: true }).fill('0.99');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(sheet(page)).toContainText('El precio mínimo de este platillo es $1.00.');
    await expect(sheet(page)).not.toContainText('Un gerente puede autorizar');
    await expect(sheet(page).getByRole('button', { name: 'Pedir PIN de gerente' })).toHaveCount(0);
    await expect(page.getByTestId('order-total')).not.toHaveText('$0.99');
  });

  test('a dish with a floor of 150 pesos asks no PIN for 50 centavos either', async ({ page }) => {
    await openSheet(page, 15000);
    await sheet(page).getByLabel('Precio', { exact: true }).fill('0.50');
    await expect(sheet(page).getByRole('button', { name: 'Pedir PIN de gerente' })).toHaveCount(0);
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(sheet(page)).toContainText('El precio mínimo de este platillo es $150.00.');
    await expect(page.getByTestId('order-total')).not.toHaveText('$0.50');
  });

  test('a dish whose own floor is under 1 peso refuses 80 centavos the same way', async ({
    page,
  }) => {
    await openSheet(page, 50);
    await sheet(page).getByLabel('Precio', { exact: true }).fill('0.80');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(sheet(page)).toContainText('El precio mínimo de este platillo es $1.00.');
    await expect(sheet(page).getByRole('button', { name: 'Pedir PIN de gerente' })).toHaveCount(0);
  });
});
