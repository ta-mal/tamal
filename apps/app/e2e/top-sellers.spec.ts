import { expect, type Page, test } from '@playwright/test';
import { enter, keepSalesOnTablet, openOrder, pairByLink, tapDish } from './helpers';

/**
 * "Lo más pedido" (#1243, design 08 section 5.2): the menu opens on the dishes this tablet sold
 * most in the last 14 days, so the usual dish is one tap. The mock is shared and never reset:
 * every dish has a name of its own, each tablet is its own, and the snapshot and the pull are
 * stripped of other tests' orders so the only history is what this test sells.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

/** The tablet hears of no order but its own: other tests' orders are taken out of what it gets. */
async function onlyOwnSales(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      const snapshot = path.endsWith('/v1/pos/snapshot');
      if (!response.ok || !(snapshot || path.endsWith('/v1/pos/sync/pull'))) return response;
      const body = (await response.clone().json()) as Record<string, unknown>;
      if (snapshot) {
        body.open_orders = [];
        body.shift_orders = [];
      } else {
        const changes = body.changes as Record<string, unknown> | undefined;
        if (changes !== undefined) changes.orders = [];
      }
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  });
}

interface Dishes {
  plain: string;
  taco: string;
  other: string;
}

async function start(page: Page): Promise<Dishes> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  if (category === undefined || kitchen === undefined) throw new Error('The demo has no menu.');
  const names = { plain: unique('Sopa'), taco: unique('Taco'), other: unique('Flan') };
  const group = await post(page, '/menu/modifier-groups', {
    name: unique('Tortilla'),
    min_select: 1,
    max_select: 1,
    options: [
      { name: 'Maíz', price_delta: 0 },
      { name: 'Harina', price_delta: 500 },
    ],
  });
  const dish = (name: string, groups: string[] = []) =>
    post(page, '/menu/items', {
      name,
      category_id: category.id,
      price: 4500,
      station_id: kitchen.id,
      modifier_group_ids: groups,
    });
  await dish(names.plain);
  await dish(names.taco, [group.id]);
  await dish(names.other);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await onlyOwnSales(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  return names;
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tabs = (page: Page) => menu(page).getByRole('group', { name: 'Categorías' });
const faces = (page: Page) => menu(page).locator('.pos-item');

async function newOrder(page: Page): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  await expect(menu(page)).toBeVisible();
}

async function find(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu(page)
    .getByRole('button', { name: new RegExp(name) })
    .click();
}

/** Sells the plain dish twice and the taco once (Maíz), sends it, and is back on Mesas. */
async function sellSome(page: Page, names: Dishes): Promise<void> {
  await newOrder(page);
  await find(page, names.plain);
  await find(page, names.plain);
  await find(page, names.taco);
  await page.getByRole('dialog', { name: names.taco }).getByLabel(/^Maíz/).click();
  await openOrder(page);
  await ticket(page).getByRole('button', { name: 'Enviar (3)' }).click();
  await expect(page.getByTestId('sent-toast')).toBeVisible();
}

for (const device of [
  { name: 'tablet', viewport: { width: 1180, height: 820 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
]) {
  test.describe(`"Lo más pedido" on the ${device.name} (#1243)`, () => {
    test.use({ viewport: device.viewport });

    test('a tablet with no sales has no tab and opens on the first category', async ({ page }) => {
      await start(page);
      await newOrder(page);
      await expect(tabs(page).getByRole('button', { name: /^Lo más pedido/ })).toHaveCount(0);
      await expect(tabs(page).getByRole('button').first()).toHaveAttribute('aria-pressed', 'true');
      await expect(faces(page).first()).toBeVisible();
    });

    test('after a sale the menu opens on it, a plain dish is one tap, a required choice still asks', async ({
      page,
    }) => {
      const names = await start(page);
      await sellSome(page, names);

      await newOrder(page);
      const top = tabs(page).getByRole('button', { name: /^Lo más pedido/ });
      await expect(top).toHaveAttribute('aria-pressed', 'true');
      await expect(top.locator('small')).toHaveText('2');
      // Most pieces first; the dish nobody sold is not there.
      await expect(faces(page)).toHaveCount(2);
      await expect(faces(page).nth(0)).toContainText(names.plain);
      await expect(faces(page).nth(1)).toContainText(names.taco);
      await expect(menu(page)).not.toContainText(names.other);

      // The one tap, on the first screen of the order.
      await tapDish(faces(page).nth(0));
      await openOrder(page);
      await expect(ticket(page).locator('.pos-tline', { hasText: names.plain })).toHaveCount(1);
      await page.keyboard.press('Escape');

      // A dish with a required option still asks it.
      await tapDish(faces(page).nth(1));
      await expect(page.getByRole('dialog', { name: names.taco })).toBeVisible();
    });

    test('the list is the same after a reload, and the other tabs are still there', async ({
      page,
    }) => {
      const names = await start(page);
      await sellSome(page, names);
      await page.reload();
      await enter(page, 'Ana', '3333');
      await newOrder(page);
      await expect(faces(page).nth(0)).toContainText(names.plain);
      await expect(faces(page)).toHaveCount(2);
      // A category is one tap away and shows the dish nobody sold.
      await tabs(page).getByRole('button').nth(1).click();
      await expect(tabs(page).getByRole('button', { name: /^Lo más pedido/ })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(names.other);
      await expect(faces(page)).toHaveCount(1);
    });
  });
}
