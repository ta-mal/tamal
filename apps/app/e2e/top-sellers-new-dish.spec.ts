import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, openOrder, pairByLink, tapDish } from './helpers';

/**
 * TM-2248 (waiter loop r146): a new dish or tonight's special enters "Lo más pedido" once it has
 * sold. The test makes its own dish, rings it once, and it is in the tab on the next order; the
 * dish is removed at the end (the mock is shared). The days before today (where the new dish
 * goes after the ranked ones) are covered by the unit tests: a browser cannot age sales.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tabs = (page: Page) => menu(page).getByRole('group', { name: 'Categorías' });

test('a new dish rung once is in "Lo más pedido" on the next order (TM-2248)', async ({ page }) => {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  if (category === undefined || kitchen === undefined) throw new Error('The demo has no menu.');
  const name = unique('Especial');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 5500, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  try {
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () => Promise.resolve({ ok: true }),
      };
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');

    const quick = () =>
      page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Venta rápida' })
        .click();
    await quick();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    await openOrder(page);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(page.getByTestId('sent-toast')).toBeVisible();

    await quick();
    const top = tabs(page).getByRole('button', { name: /^Lo más pedido/ });
    await expect(top).toHaveAttribute('aria-pressed', 'true');
    await expect(menu(page).locator('.pos-item', { hasText: name })).toHaveCount(1);
  } finally {
    await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});
