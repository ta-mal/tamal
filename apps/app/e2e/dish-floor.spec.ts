import { expect, type Page, test } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink, tapDish, typePin } from './helpers';

/**
 * The price floor of an open-price dish (#750, proposed), against the mock: the tablet refuses a
 * price under it and says what the least is. The dish has a name no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeFish(page: Page, floor: number | null): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Robalo');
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

async function startCounterOrder(page: Page, floor: number | null): Promise<string> {
  const fish = await makeFish(page, floor);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(fish);
  await tapDish(menu.getByRole('button', { name: new RegExp(fish) }));
  return fish;
}

const sheet = (page: Page) => page.getByRole('dialog');

test.describe('the price floor of an open-price dish (#750)', () => {
  test('a price under the floor waits for a manager PIN and the floor itself does not', async ({
    page,
  }) => {
    await startCounterOrder(page, 15000);
    const price = sheet(page).getByLabel('Precio', { exact: true });
    await price.fill('149.99');
    await expect(sheet(page)).toContainText('El precio mínimo de este platillo es $150.00.');
    await expect(sheet(page)).toContainText(
      'Un gerente puede autorizar un precio menor con su PIN.',
    );
    // Nothing is added until the PIN is typed.
    await sheet(page).getByRole('button', { name: 'Pedir PIN de gerente' }).click();
    await expect(sheet(page).getByRole('radio', { name: 'Marisol' })).toBeVisible();
    await expect(page.getByTestId('order-total')).not.toHaveText('$149.99');

    await price.fill('150');
    await expect(sheet(page)).not.toContainText('Un gerente puede autorizar');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(page.getByTestId('order-total')).toHaveText('$150.00');
  });

  test('a manager PIN allows the price under the floor; a wrong PIN allows nothing', async ({
    page,
  }) => {
    await startCounterOrder(page, 15000);
    await sheet(page).getByLabel('Precio', { exact: true }).fill('100');
    await sheet(page).getByRole('button', { name: 'Pedir PIN de gerente' }).click();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    // #1295: with one manager on the tablet the box names no one ("Pide a un gerente ...").
    await expect(sheet(page)).toContainText(
      'Pide a un gerente que escriba su PIN para autorizar este precio.',
    );
    await typePin(page, '9999');
    await expect(sheet(page)).toContainText('PIN incorrecto');
    await expect(page.getByTestId('order-total')).not.toHaveText('$100.00');

    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$100.00');
  });

  test('a dish with no floor takes 1 peso (the plain floor is in dish-floor-plain.spec.ts)', async ({
    page,
  }) => {
    await startCounterOrder(page, null);
    await sheet(page).getByLabel('Precio', { exact: true }).fill('1');
    await sheet(page)
      .getByRole('button', { name: /^Agregar/ })
      .click();
    await expect(page.getByTestId('order-total')).toHaveText('$1.00');
  });
});
