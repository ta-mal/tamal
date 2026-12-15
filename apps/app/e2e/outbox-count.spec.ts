import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { expect, test } from './scoped';

/**
 * What the waiter sees of the outbox (#143): a sale the server has not confirmed shows as "1 sin
 * subir" next to the sync chip, and the red "more than a day" badge stays away while it is fresh.
 * The 24-hour rule itself is a unit test (`src/shell/outboxNotice.test.ts`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

test('a sale the server has not confirmed shows as waiting, and no red badge while fresh', async ({
  page,
}) => {
  await keepSalesOnTablet(page);
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const dish = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: dish, category_id: category?.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);

  await pairByLink(page);
  await enter(page, 'Marisol', '1111');
  await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
  await expect(page.getByTestId('outbox-count')).toHaveCount(0);

  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await menu.getByRole('button', { name: new RegExp(dish) }).click();
  await expect(page.getByRole('region', { name: 'Pedido' })).toContainText(dish);
  await page.getByRole('button', { name: 'Volver a las mesas' }).click();

  await expect(page.getByTestId('outbox-count')).toHaveText('1 sin subir', { timeout: 25_000 });
  await expect(page.getByTestId('outbox-late')).toHaveCount(0);
});

test('a sale made with no network at all is counted at once', async ({ page }) => {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const dish = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: dish, category_id: category?.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);

  await pairByLink(page);
  await enter(page, 'Marisol', '1111');
  await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 25_000 });
  // The screens load on first use: open them while there is a network, then cut it.
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await expect(menu.getByRole('button', { name: new RegExp(dish) })).toBeVisible();
  await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
  // The browser itself is offline: the engine asks nothing, so only the write can update the count.
  await page.context().setOffline(true);
  await menu.getByRole('button', { name: new RegExp(dish) }).click();
  await expect(page.getByRole('region', { name: 'Pedido' })).toContainText(dish);
  await page.getByRole('button', { name: 'Volver a las mesas' }).click();

  await expect(page.getByText('Sin internet: la tablet sigue funcionando.')).toBeVisible();
  // No cycle can run offline: the count comes from the write itself.
  await expect(page.getByTestId('outbox-count')).toHaveText('1 sin subir', { timeout: 3_000 });
});
