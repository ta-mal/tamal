import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * Moving an order to another table, joining two orders and handing one to another waiter (#170),
 * against the mock API. Every test sells on tables of its own (`giveOwnTable`, #775) and keeps
 * what it sells on its own tablet (`keepSalesOnTablet`): the mock is shared and never reset.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return name;
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Mesa / });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** A tablet with three tables of its own and the dish to sell; Ana is in. */
async function tablet(page: Page) {
  const labels = [await giveOwnTable(page), await giveOwnTable(page), await giveOwnTable(page)];
  const dish = await makeDish(page);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  return { labels, dish };
}

async function sell(page: Page, label: string, dish: string, send = false): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  if (send) {
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  }
}

async function openSheet(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Mover o unir' }).click();
  await expect(sheet(page)).toBeVisible();
}

test.describe('move, join and hand over (#170)', () => {
  test('moves the order to a free table: the old one is free, the new one is taken', async ({
    page,
  }) => {
    const { labels, dish } = await tablet(page);
    const [first, , third] = labels as [string, string, string];
    await sell(page, first, dish);
    await openSheet(page);
    await sheet(page).getByRole('button', { name: third, exact: true }).click();
    await sheet(page)
      .getByRole('button', { name: `Mover a Mesa ${third}` })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${third}` })).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await leaveOrder(page);
    await expect(tile(page, first)).toContainText('Libre');
    await expect(tile(page, third)).not.toContainText('Libre');
  });

  test('hands the order to Beto', async ({ page }) => {
    const { labels, dish } = await tablet(page);
    await sell(page, labels[0] ?? '', dish);
    await openSheet(page);
    await sheet(page).getByRole('button', { name: 'Cambiar mesero' }).click();
    // #1718 (design 5.7): the tap on the name hands it over; nothing to confirm after it.
    await sheet(page).getByRole('button', { name: 'Beto', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    await openSheet(page);
    await sheet(page).getByRole('button', { name: 'Cambiar mesero' }).click();
    await expect(sheet(page)).toContainText('Ahora la atiende Beto.');
  });

  test('joins an order with unsent dishes into another with no PIN: the total is the sum', async ({
    page,
  }) => {
    const { labels, dish } = await tablet(page);
    const [first, second] = labels as [string, string, string];
    await sell(page, first, dish);
    await leaveOrder(page);
    await sell(page, second, dish);
    await openSheet(page);
    await sheet(page).getByRole('button', { name: 'Unir cuentas' }).click();
    await sheet(page)
      .getByRole('button', { name: new RegExp(`Mesa ${first}`) })
      .click();
    await sheet(page)
      .getByRole('button', { name: `Unir con Mesa ${first}` })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${first}` })).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$80.00');
    await leaveOrder(page);
    // TM-1830: the table that went into the join is not free: it says where it went.
    await expect(tile(page, second)).toContainText(`Unida a Mesa ${first}`);
    await expect(tile(page, second)).not.toContainText('Libre');
  });

  test('a dish with a discount joins with it: the manager types the PIN again for the copy (#850)', async ({
    page,
  }) => {
    const { labels, dish } = await tablet(page);
    const [first, second] = labels as [string, string, string];
    await sell(page, first, dish);
    await leaveOrder(page);
    // The order on the screen is the one that joins into the one picked: it has the discount.
    await sell(page, second, dish);
    await ticket(page)
      .getByRole('button', { name: `Descuento en ${dish}` })
      .click();
    const discount = page.getByRole('dialog', { name: /^Descuento / });
    await discount.getByRole('button', { name: '10 %' }).click();
    await discount.getByRole('radio', { name: 'Promoción' }).click();
    await discount.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(page.getByTestId('order-total')).toHaveText('$36.00');
    await openSheet(page);
    await sheet(page).getByRole('button', { name: 'Unir cuentas' }).click();
    await sheet(page)
      .getByRole('button', { name: new RegExp(`Mesa ${first}`) })
      .click();
    await expect(sheet(page)).toContainText('descuento');
    // The manager sees each dish and its value before typing the PIN (#929).
    await expect(sheet(page).getByTestId('merge-signs')).toContainText(`${dish}: 10 %`);
    await sheet(page).getByRole('button', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$76.00');
    await expect(ticket(page).getByTestId('line-discount')).toContainText('Autorizó Marisol');
  });

  test('joining a sent dish asks a manager PIN; a wrong one joins nothing', async ({ page }) => {
    const { labels, dish } = await tablet(page);
    const [first, second] = labels as [string, string, string];
    await sell(page, first, dish);
    await leaveOrder(page);
    await sell(page, second, dish, true);
    await openSheet(page);
    await sheet(page).getByRole('button', { name: 'Unir cuentas' }).click();
    await sheet(page)
      .getByRole('button', { name: new RegExp(`Mesa ${first}`) })
      .click();
    await sheet(page).getByRole('button', { name: 'Marisol' }).click();
    await typePin(page, '9999');
    await expect(sheet(page)).toContainText('PIN incorrecto');
    await expect(page.locator('.pos-order-head').getByRole('heading')).toHaveText(`Mesa ${second}`);
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${first}` })).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$80.00');
  });
});
