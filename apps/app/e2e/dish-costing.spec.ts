import { AxeBuilder } from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from './scoped';
import { animationsEnded, openPlace, signInDemo } from './shell-helpers';

/**
 * Costos (#191, redone in #2064), against the mock. The storeroom (prices, recipes) is this
 * test's own (`./scoped`); the menu is shared, so a dish another test makes may be in the list:
 * it has no cost and goes last. The demo's own: 40 dishes, "Alambre de res" leaves the most.
 */

/** "Costos" is in the bar or rail; on a phone it sits behind "Más". */
async function goCosting(page: Page): Promise<void> {
  await openPlace(page, 'Costos');
}

const TABLET = { width: 1180, height: 820 };
const PHONE = { width: 390, height: 844 };
const OWNER = { Authorization: 'Bearer mock-owner' };

async function openCosting(page: Page, size = TABLET): Promise<void> {
  await page.setViewportSize(size);
  await signInDemo(page, 'dueño');
  await goCosting(page);
  await expect(rows(page).first()).toBeVisible();
}

const table = (page: Page) => page.getByRole('region', { name: 'Costo de cada platillo' });
const rows = (page: Page) =>
  table(page)
    .getByRole('row')
    .filter({ has: page.locator('td') });
const rowOf = (page: Page, name: string) =>
  rows(page).filter({ has: page.locator('.costing-name', { hasText: name }) });
const search = (page: Page, text: string) =>
  page.getByRole('searchbox', { name: 'Buscar platillo' }).fill(text);
const filter = (page: Page, name: RegExp) =>
  page.getByRole('group', { name: 'Qué platillos ver' }).getByRole('button', { name });
const countIn = async (page: Page, name: RegExp) =>
  Number(/\((\d+)\)/.exec(await filter(page, name).innerText())?.[1]);
const panel = (page: Page) => page.getByRole('dialog');

/** Asks the API as the owner, in this test's storeroom. */
async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const answer = await page.request.fetch(`/v1${path}`, { method, headers: OWNER, data });
  expect(answer.ok(), await answer.text()).toBe(true);
  return (answer.status() === 204 ? undefined : await answer.json()) as T;
}
const find = async (page: Page, path: string, name: string) => {
  const { items } = await api<{ items: { id: string; name: string }[] }>(page, 'GET', path);
  const id = items.find((each) => each.name === name)?.id;
  if (id === undefined) throw new Error(`no ${name}`);
  return id;
};

const made: string[] = [];
test.afterEach(async ({ page }) => {
  for (const id of made.splice(0)) await api(page, 'DELETE', `/menu/items/${id}`);
});

async function makeDish(page: Page, price: number, taxRate = '0.16') {
  const name = `Platillo ${randomUUID().slice(0, 8)}`;
  const body = {
    name,
    category_id: await find(page, '/menu/categories', 'Tacos'),
    price,
    tax_rate: taxRate,
  };
  const { id } = await api<{ id: string }>(page, 'POST', '/menu/items', body);
  made.push(id);
  return { id, name };
}
const giveRecipe = (page: Page, dish: string, ...lines: [ingredient: string, qty: string][]) =>
  api(page, 'POST', '/recipes', {
    target_kind: 'menu_item',
    target_id: dish,
    yield_qty: '1',
    status: 'confirmed',
    lines: lines.map(([ingredient_id, qty]) => ({ ingredient_id, qty, unit: 'pza' })),
  });

/** The widths of the two parts of a row's bar, in percent of it. */
const widths = (page: Page, name: string) =>
  rowOf(page, name)
    .locator('.grow-bar-track')
    .evaluate((bar) =>
      [...bar.children].map((part) =>
        Math.round((part.getBoundingClientRect().width / bar.getBoundingClientRect().width) * 100),
      ),
    );

test.describe('dish costing (#191, #2064)', () => {
  test('has two sections and grades nothing: no target, suggested price or sales', async ({
    page,
  }) => {
    await openCosting(page);
    const screen = page.locator('.costing');
    await expect(screen).not.toContainText(/meta|objetivo|margen|sugerido|cóbralo|vendid/i);
    await expect(table(page).getByRole('columnheader')).toHaveText([
      'Platillo',
      'Costo y utilidad, en porcentaje',
      'Precio con IVA',
      'Costo',
      'Utilidad',
    ]);
    const tabs = page.getByRole('tablist', { name: 'Secciones de Costos' });
    await tabs.getByRole('tab', { name: 'Precios de insumos' }).click();
    await expect(page.getByText('Cómo ha cambiado el precio de cada insumo.')).toBeVisible();
    await tabs.getByRole('tab', { name: 'Costo por platillo' }).click();
    await expect(table(page)).toBeVisible();
  });

  test('the toolbar fits on one line on a tablet', async ({ page }) => {
    await openCosting(page);
    const boxes = await Promise.all(
      [
        page.getByRole('searchbox', { name: 'Buscar platillo' }),
        page.getByRole('group', { name: 'Qué platillos ver' }),
        page.getByLabel('Categoría'),
      ].map((l) => l.boundingBox()),
    );
    const middles = boxes.map((b) => (b?.y ?? 0) + (b?.height ?? 0) / 2);
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(6);
  });

  test("C1: the figures are the API's and the two percentages add up to 100", async ({ page }) => {
    await openCosting(page);
    const alambre = rowOf(page, 'Alambre de res');
    await expect(alambre.getByRole('cell')).toHaveText(['49.1%50.9%', '$145', '$61.36', '$63.64']);
    await expect(alambre.getByRole('img')).toHaveAccessibleName('Costo 49.1%, utilidad 50.9%');
    await animationsEnded(page);
    expect(await widths(page, 'Alambre de res')).toEqual([49, 51]);
    const bars = await rows(page).locator('.costing-bar-words').allInnerTexts();
    expect(bars.length).toBeGreaterThan(5);
    for (const bar of bars) {
      const [cost = NaN, profit = NaN] = [...bar.matchAll(/(-?[\d.]+)%/g)].map((m) => Number(m[1]));
      expect(Math.round(cost * 10) + Math.round(profit * 10)).toBe(1000);
    }
  });

  test('what leaves the most pesos goes first, over every page of the API', async ({ page }) => {
    // The API answers seven dishes at a time: the order and the counts are still of all of them.
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      async (route) => {
        const url = new URL(route.request().url());
        url.searchParams.set('limit', '7');
        await route.continue({ url: url.toString() });
      },
    );
    await openCosting(page);
    expect(await countIn(page, /^Todos/)).toBeGreaterThanOrEqual(40);
    await expect(rows(page).locator('.costing-name')).toHaveText([
      /^Alambre de res/,
      /^Tacos campechanos/,
      /^Gringa de pastor/,
      /^Tacos de longaniza/,
      /^Platillo del día/,
      /^Tacos de bistec/,
      /^Tacos al pastor/,
      /^Torta de pastor/,
      /^Tacos de suadero/,
      /^Quesadilla de queso/,
    ]);
  });

  test('C2: a dish with no recipe says "Sin costo", with no bar and no profit', async ({
    page,
  }) => {
    await openCosting(page);
    await search(page, 'Guacamole');
    const row = rowOf(page, 'Guacamole con totopos');
    await expect(row.getByRole('cell')).toHaveText(['', '$75', 'Sin costo', '—']);
    await expect(row.locator('.grow-bar')).toHaveCount(0);
  });

  test('C3: a recipe with an unpriced ingredient says "Incompleto", not a partial cost', async ({
    page,
  }) => {
    const dish = await makeDish(page, 5000);
    const unpriced = await api<{ id: string }>(page, 'POST', '/ingredients', {
      name: 'Epazote',
      base_unit: 'pza',
    });
    const water = await find(page, '/ingredients', 'Agua natural 600 ml');
    await giveRecipe(page, dish.id, [water, '1'], [unpriced.id, '1']);
    await openCosting(page);
    await search(page, dish.name);
    const row = rowOf(page, dish.name);
    await expect(row.getByRole('cell')).toHaveText(['', '$50', 'Incompleto', '—']);
    await expect(row.locator('.grow-bar')).toHaveCount(0);
    // it has a recipe: it is not one of "Sin receta"
    await filter(page, /^Sin receta/).click();
    await expect(page.getByText('Ningún platillo coincide con lo que buscas.')).toBeVisible();
    await filter(page, /^Todos/).click();
    await row.getByRole('button').click();
    await expect(panel(page).getByLabel('Resumen')).toContainText('Incompleto');
    await expect(panel(page).getByLabel('Precio de Epazote por pza')).toHaveValue('');
  });

  test('C4: a cost above the price is a loss, and the bar stays in its place', async ({ page }) => {
    // Three bottles at $6 in a dish of $11.60, $10 without IVA.
    const dish = await makeDish(page, 1160);
    const water = await find(page, '/ingredients', 'Agua natural 600 ml');
    await giveRecipe(page, dish.id, [water, '3']);
    await openCosting(page);
    await search(page, dish.name);
    const row = rowOf(page, dish.name);
    await expect(row.getByRole('cell')).toHaveText(['180%-80%', '$11.60', '$18.00', '-$8.00']);
    await animationsEnded(page);
    expect(await widths(page, dish.name)).toEqual([100, 0]);
    await page.setViewportSize(PHONE);
    await expect(row.getByRole('cell')).toHaveText(['$11.60', '$18.00180%', '-$8.00-80%']);
  });

  test('a cost with no percentage (no price, or ten times it) shows its pesos and no bar', async ({
    page,
  }) => {
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: { name: string }[] };
        const free = { price: 0, price_net: 0, food_cost_pct: null, margin: -6136 };
        const items = body.items.map((d) => (d.name === 'Alambre de res' ? { ...d, ...free } : d));
        await route.fulfill({ response: answer, json: { ...body, items } });
      },
    );
    await openCosting(page);
    await search(page, 'Alambre de res');
    const row = rowOf(page, 'Alambre de res');
    await expect(row.getByRole('cell')).toHaveText(['', '$0', '$61.36', '-$61.36']);
    await expect(row.locator('.grow-bar')).toHaveCount(0);
  });

  test('C5: a new dish with no recipe adds one to Todos and one to Sin receta', async ({
    page,
  }) => {
    // The menu is shared: the dishes other tests make meanwhile are left out of the second read.
    let first: { menu_item_id: string }[] | null = null;
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: { menu_item_id: string }[] };
        const items =
          first === null
            ? body.items
            : [...first, ...body.items.filter((d) => made.includes(d.menu_item_id))];
        first ??= body.items;
        await route.fulfill({ response: answer, json: { ...body, items } });
      },
    );
    await openCosting(page);
    const before = [await countIn(page, /^Todos/), await countIn(page, /^Sin receta/)];
    const dish = await makeDish(page, 5000);
    // coming back to the list reads it again
    await page.getByRole('tab', { name: 'Precios de insumos' }).click();
    await page.getByRole('tab', { name: 'Costo por platillo' }).click();
    await expect(filter(page, /^Todos/)).toHaveText(`Todos (${String((before[0] ?? 0) + 1)})`);
    await expect(filter(page, /^Sin receta/)).toHaveText(
      `Sin receta (${String((before[1] ?? 0) + 1)})`,
    );
    await filter(page, /^Sin receta/).click();
    await search(page, dish.name);
    await expect(rowOf(page, dish.name)).toContainText('Sin costo');
    await search(page, 'Alambre de res');
    await expect(rows(page)).toHaveCount(0);
  });

  test('C6: with IVA of 0 % or 8 % the percentage is of the right price without IVA', async ({
    page,
  }) => {
    // Both are $20 without IVA and cost $6: 30 %. At 16 % they would say 34.8 % and 32.2 %.
    const zero = await makeDish(page, 2000, '0');
    const border = await makeDish(page, 2160, '0.08');
    const water = await find(page, '/ingredients', 'Agua natural 600 ml');
    for (const dish of [zero, border]) await giveRecipe(page, dish.id, [water, '1']);
    await openCosting(page);
    await search(page, zero.name);
    await expect(rowOf(page, zero.name).getByRole('cell')).toHaveText([
      '30%70%',
      '$20',
      '$6.00',
      '$14.00',
    ]);
    await search(page, border.name);
    await expect(rowOf(page, border.name).getByRole('cell')).toHaveText([
      '30%70%',
      '$21.60',
      '$6.00',
      '$14.00',
    ]);
  });

  test('the cost has the colour the restaurant chose', async ({ page }) => {
    await page.route(
      (url) => url.pathname === '/v1/settings',
      async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as { chart_colors: object };
        const chart_colors = { ...body.chart_colors, dish_cost: 'lila' };
        await route.fulfill({ response: answer, json: { ...body, chart_colors } });
      },
    );
    await openCosting(page);
    const part = rowOf(page, 'Alambre de res').locator('.grow-bar-part').first();
    await expect(part).toHaveCSS('background-color', 'rgb(198, 184, 243)');
  });

  test('ten dishes per page, and a filter starts again at the first (#1398)', async ({ page }) => {
    await openCosting(page);
    const pages = page.getByRole('navigation', { name: 'Páginas de platillos' });
    await expect(pages).toContainText(/1–10 de \d+/);
    await expect(pages.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    await pages.getByRole('button', { name: 'Siguiente' }).click();
    await expect(pages).toContainText(/11–20 de \d+/);
    await expect(rowOf(page, 'Alambre de res')).toHaveCount(0);
    await filter(page, /^Sin receta/).click();
    await expect(pages).toContainText(/1–10 de \d+/);
    await filter(page, /^Todos/).click();
    await page.getByLabel('Categoría').selectOption({ label: 'Bebidas' });
    await expect(rows(page).first()).toContainText('Agua de jamaica');
    await search(page, 'horchata');
    await expect(rows(page)).toHaveCount(1);
    await expect(pages).toHaveCount(0);
  });

  test('searches without caring for accents', async ({ page }) => {
    await openCosting(page);
    await page.getByRole('searchbox', { name: 'Buscar platillo' }).fill('VOLCAN');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Volcán de pastor');
    await page.getByRole('searchbox', { name: 'Buscar platillo' }).fill('zzz');
    await expect(page.getByText('Ningún platillo coincide con lo que buscas.')).toBeVisible();
  });

  test('a dish opens in a panel over the list, and closing it leaves the page where it was', async ({
    page,
  }) => {
    await openCosting(page);
    const opener = rowOf(page, 'Torta de pastor').getByRole('button');
    await opener.scrollIntoViewIfNeeded();
    const y = (await opener.boundingBox())?.y;
    await opener.click();
    await expect(panel(page).getByRole('heading', { name: 'Torta de pastor' })).toBeVisible();
    const summary = panel(page).getByLabel('Resumen');
    for (const figure of ['$34.49', '$34.48']) await expect(summary).toContainText(figure);
    const price = panel(page).getByRole('region', { name: 'Precio', exact: true });
    for (const figure of ['$80.00', '$68.97']) await expect(price).toContainText(figure);
    await expect(panel(page).getByRole('img')).toHaveAccessibleName('Costo 50%, utilidad 50%');
    await expect(panel(page)).not.toContainText(/meta|margen|sugerido|cóbralo/i);
    const parts = panel(page).getByRole('list', { name: 'Ingredientes de la receta' });
    expect(await parts.getByRole('listitem').count()).toBeGreaterThan(1);
    await panel(page).getByRole('button', { name: 'Cerrar' }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect((await opener.boundingBox())?.y).toBe(y);
  });

  test('an account that cannot change a dish sees where its cost comes from', async ({ page }) => {
    await page.route('**/v1/me', async (route) => {
      const answer = await route.fetch();
      const me = (await answer.json()) as object;
      const permissions = ['costing.read', 'catalog.read', 'inventory.read'];
      await route.fulfill({ response: answer, json: { ...me, role: 'support', permissions } });
    });
    await openCosting(page);
    await rowOf(page, 'Torta de pastor').getByRole('button').click();
    const parts = panel(page).getByRole('region', { name: 'Ingredientes del platillo' });
    await expect(parts).toBeVisible();
    expect(await parts.getByRole('row').count()).toBeGreaterThan(2);
    await expect(
      panel(page)
        .getByText(/^Precios de /)
        .first(),
    ).toBeVisible();
    await expect(panel(page).getByRole('button', { name: /Guardar/ })).toHaveCount(0);
  });

  test("another place's costs are never shown under the place just picked", async ({ page }) => {
    // Two places: the mock's, and a copy of it. The copy's costs are held back.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let secondId = '';
    await page.route(
      (url) => url.pathname === '/v1/locations',
      async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: Record<string, unknown>[] };
        const first = body.items[0] ?? {};
        secondId = '00000000-0000-4000-8000-0000000000b2';
        body.items.push({ ...first, id: secondId, name: 'Sucursal Norte' });
        await route.fulfill({ response: answer, json: body });
      },
    );
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      async (route) => {
        if (new URL(route.request().url()).searchParams.get('location_id') === secondId) {
          await held;
        }
        await route.fallback();
      },
    );
    await openCosting(page);
    // the bar at the top says the branch on screen (#1398)
    await page.getByLabel('Sucursal').selectOption({ label: 'Sucursal Norte' });
    await expect(page.locator('.shell-branch')).toContainText('Sucursal Norte');
    await expect(page.getByText('Calculando los costos…')).toBeVisible();
    await expect(table(page)).toHaveCount(0);
    release();
    await expect(rows(page).first()).toBeVisible();
  });

  test('a failed read says so and can be retried', async ({ page }) => {
    let fail = true;
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      (route) => {
        if (!fail) return route.fallback();
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      },
    );
    await signInDemo(page, 'dueño');
    await goCosting(page);
    await expect(page.getByRole('alert')).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(rows(page).first()).toBeVisible();
  });

  for (const [where, size] of [
    ['a tablet', TABLET],
    ['a phone', PHONE],
    ['a narrow phone', { width: 360, height: 640 }],
  ] as const) {
    test(`fits ${where} and is accessible, with a dish open too`, async ({ page }) => {
      await openCosting(page, size);
      await animationsEnded(page);
      for (const box of [page.locator('html'), table(page)])
        expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await rows(page).first().getByRole('button').click();
      await expect(panel(page).getByRole('region').first()).toBeVisible();
      await animationsEnded(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }

  test('on a phone each percentage is under its figure', async ({ page }) => {
    await openCosting(page, PHONE);
    const alambre = rowOf(page, 'Alambre de res');
    await expect(alambre.getByRole('cell')).toHaveText(['$145', '$61.3649.1%', '$63.6450.9%']);
    await expect(alambre.locator('.grow-bar')).toBeVisible();
  });

  test('with reduced motion the bars are full from the start', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openCosting(page);
    expect(await widths(page, 'Alambre de res')).toEqual([49, 51]);
  });
});
