import type { Page } from '@playwright/test';
import { expect, test } from './base';
import { dishPanel, dishRow, fillDish, newDish, openDish, openMenu, said } from './menu-helpers';
import { makeDishes, OWNER, post, unique } from './r6-helpers';
import { animationsEnded } from './shell-helpers';

/**
 * A dish that changes under its panel, and answers that do not say what became of a save (#2065).
 * The mock ignores `version` and keeps one price and one mark per dish: `realRules` adds what
 * `app.update_menu_item` does (an old version is 409; price and mark are each location's).
 */
const CENTRO = '00000000-0000-4000-8000-0000000000f1';
const POLANCO = '00000000-0000-4000-8000-0000000000f2';
const DISH = /\/v1\/menu\/items\/([0-9a-f-]{36})(\?.*)?$/;
interface Dish extends Record<string, unknown> {
  id: string;
  name: string;
  version: number;
  price: number;
}
type Body = Record<string, unknown>;
interface List {
  items: Dish[];
}
const failure = (status: number, code: string, message_es: string) => ({
  status,
  json: { error: { code, message: 'x', message_es } },
});

async function realRules(page: Page, twoPlaces = false) {
  const moved = new Map<string, number>();
  const places = new Map<string, Body>();
  const sent: Body[] = [];
  const net = { slowList: false };
  const key = (id: string, at: string | null) => `${id}/${at ?? CENTRO}`;
  const as = (dish: Dish, at: string | null): Dish => ({
    ...dish,
    ...places.get(key(dish.id, at)),
    version: dish.version + (moved.get(dish.id) ?? 0),
  });
  const read = async (id: string, at: string | null = null) =>
    as(
      (await (await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER })).json()) as Dish,
      at,
    );
  /** A PATCH, by the app or by someone else. */
  const patch = async (id: string, body: Body) => {
    const { version, location_id: at = null, ...rest } = body as Body & { location_id?: string };
    if (version !== undefined && version !== (await read(id)).version)
      return failure(409, 'version_conflict', 'Este platillo cambió desde que lo viste.');
    if (twoPlaces) {
      const own = Object.fromEntries(
        ['price', 'is_available'].filter((k) => k in rest).map((k) => [k, rest[k]]),
      );
      delete rest.price;
      delete rest.is_available;
      for (const each of at === null ? [CENTRO, POLANCO] : [at])
        places.set(key(id, each), { ...places.get(key(id, each)), ...own });
    }
    if (Object.keys(rest).length === 0) moved.set(id, (moved.get(id) ?? 0) + 1);
    else await page.request.patch(`/v1/menu/items/${id}`, { headers: OWNER, data: rest });
    return { status: 200, json: await read(id, at) };
  };
  if (twoPlaces)
    await page.route(
      (url) => url.pathname === '/v1/locations',
      async (route) => {
        const answer = await route.fetch();
        const list = (await answer.json()) as List;
        const [first] = list.items;
        const items = [
          { ...first, id: CENTRO, name: 'Centro' },
          { ...first, id: POLANCO, name: 'Polanco' },
        ];
        await route.fulfill({ response: answer, json: { ...list, items } });
      },
    );
  await page.route(
    (url) => url.pathname === '/v1/menu/items',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (net.slowList) await new Promise((done) => setTimeout(done, 4000));
      const answer = await route.fetch();
      const list = (await answer.json()) as List;
      return route.fulfill({
        response: answer,
        json: { ...list, items: list.items.map((d) => as(d, null)) },
      });
    },
  );
  await page.route(DISH, async (route) => {
    const request = route.request();
    const id = DISH.exec(request.url())?.[1] ?? '';
    if (request.method() === 'GET') {
      const at = new URL(request.url()).searchParams.get('location_id');
      return route.fulfill({ json: await read(id, at) });
    }
    if (request.method() !== 'PATCH') return route.fallback();
    const body = request.postDataJSON() as Body;
    sent.push(body);
    return route.fulfill(await patch(id, body));
  });
  return { sent, net, read, patch };
}

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const save = (page: Page) => press(page, 'Guardar cambios');
const price = (page: Page) => page.getByLabel('Precio con IVA');
const alert = (page: Page) => dishPanel(page).getByRole('alert');
const saidSaved = (page: Page) =>
  page.locator('[data-sonner-toast]').filter({ hasText: 'se guardó' });
const CHANGED = 'Este platillo cambió desde que lo viste';

/** The next PATCH gets no answer; `arrives` says if the server had it. */
async function loseOnePatch(page: Page, arrives: ((body: Body) => Promise<unknown>) | null) {
  let lose = true;
  await page.route(DISH, async (route) => {
    if (route.request().method() !== 'PATCH' || !lose) return route.fallback();
    lose = false;
    await arrives?.(route.request().postDataJSON() as Body);
    return route.abort('connectionreset');
  });
}

for (const what of ['price', 'mark'] as const)
  test(`with two locations, a dish opened again before the list reloads saves (${what})`, async ({
    page,
  }) => {
    const server = await realRules(page, true);
    const name = unique('Reabierto');
    const [id = ''] = await makeDishes(page, [name]);
    await openMenu(page);
    await openDish(page, name);
    server.net.slowList = true;
    if (what === 'price') {
      await page.getByLabel('Precio para').selectOption(POLANCO);
      await page.getByLabel('Precio con IVA en Polanco').fill('52');
    } else await press(page, 'Marcar como agotado');
    await save(page);
    await expect(dishPanel(page)).toHaveCount(0);
    await openDish(page, name);
    await expect(price(page)).toHaveValue('45.00'); // the list's price, not Polanco's
    await page.getByLabel('Qué lleva').fill('Con queso');
    await save(page);
    await expect(dishPanel(page)).toHaveCount(0);
    expect(await server.read(id)).toMatchObject({ description: 'Con queso', price: 4500 });
  });

for (const twoPlaces of [false, true])
  test(`a price typed again as it was does not undo another person's (${twoPlaces ? 'two' : 'one'})`, async ({
    page,
  }) => {
    const server = await realRules(page, twoPlaces);
    const name = unique('Igual');
    const [id = ''] = await makeDishes(page, [name]);
    await openMenu(page);
    await openDish(page, name);
    await price(page).fill('45'); // it said 45.00
    await page.getByLabel('Qué lleva').fill('Con queso');
    await server.patch(id, { price: 6000 });
    await save(page);
    await expect(alert(page)).toContainText(CHANGED);
    await expect(price(page)).toHaveValue('60.00');
    await save(page);
    await expect(dishPanel(page)).toHaveCount(0);
    expect((await server.read(id, POLANCO)).price).toBe(6000);
  });

test("after a lost save, one location's new price does not go to the others", async ({ page }) => {
  const server = await realRules(page, true);
  const name = unique('Una sucursal');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await price(page).fill('50');
  await price(page).fill('45.00');
  await page.getByLabel('Qué lleva').fill('Con queso');
  await loseOnePatch(page, null);
  await save(page);
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await server.patch(id, { price: 6000, location_id: CENTRO });
  await save(page);
  await expect(alert(page)).toContainText(CHANGED);
  await save(page);
  await expect(dishPanel(page)).toHaveCount(0);
  expect((await server.read(id, CENTRO)).price).toBe(6000);
  expect((await server.read(id, POLANCO)).price).toBe(4500);
});

for (const arrives of [false, true])
  test(`a price for every location does not undo one location's, after a lost save that ${arrives ? 'went in' : 'did not'}`, async ({
    page,
  }) => {
    const server = await realRules(page, true);
    const name = unique('Pisado');
    const [id = ''] = await makeDishes(page, [name]);
    await openMenu(page);
    await openDish(page, name);
    await price(page).fill('52');
    await loseOnePatch(page, arrives ? (body) => server.patch(id, body) : null);
    await save(page);
    await expect(alert(page)).toContainText('No llegó la respuesta');
    await server.patch(id, { price: 6000, location_id: POLANCO });
    if (arrives) await price(page).fill('55');
    await save(page);
    await expect(alert(page)).toContainText(CHANGED);
    expect((await server.read(id, POLANCO)).price).toBe(6000);
  });

test("a lost price for every location is not told as saved by one location's same price", async ({
  page,
}) => {
  const server = await realRules(page, true);
  const name = unique('Coincide');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await price(page).fill('52');
  await loseOnePatch(page, null);
  await save(page);
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await server.patch(id, { price: 5200, location_id: CENTRO });
  await save(page);
  await expect(alert(page)).toContainText(CHANGED);
  await save(page);
  await expect(dishPanel(page)).toHaveCount(0);
  for (const at of [CENTRO, POLANCO]) expect((await server.read(id, at)).price).toBe(5200);
});

for (const arrives of [true, false])
  test(`“Como el restaurante” over that same rate, ${arrives ? 'stored' : 'not stored'} and with no answer, blames nobody`, async ({
    page,
  }) => {
    const server = await realRules(page);
    const name = unique('Tasa');
    const [id = ''] = await makeDishes(page, [name], { tax_rate: '0.16' });
    await openMenu(page);
    await openDish(page, name);
    await page.getByLabel('IVA', { exact: true }).selectOption('');
    await loseOnePatch(page, arrives ? (body) => server.patch(id, body) : null);
    await save(page);
    await expect(alert(page)).toContainText('No llegó la respuesta');
    await save(page);
    await expect(dishPanel(page)).toHaveCount(0);
    expect(server.sent.at(-1)).toMatchObject({ tax_rate: null });
  });

test('a lost price of a dish that only one location sells is saved again', async ({ page }) => {
  const server = await realRules(page, true);
  const name = unique('Propio');
  const [id = ''] = await makeDishes(page, [name]);
  // As `menu_reads.answer_location`: it is not there for another location.
  await page.route(DISH, (route) =>
    route.request().method() === 'GET' && route.request().url().includes(POLANCO)
      ? route.fulfill(failure(404, 'not_found', 'No se encontró.'))
      : route.fallback(),
  );
  await openMenu(page);
  await openDish(page, name);
  await price(page).fill('52');
  await loseOnePatch(page, null);
  await save(page);
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await save(page);
  await expect(dishPanel(page)).toHaveCount(0);
  expect((await server.read(id)).price).toBe(5200);
});

test('a price for every location and a mark saved together: the list has the new price', async ({
  page,
}) => {
  const server = await realRules(page, true);
  const name = unique('Precio y marca');
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  server.net.slowList = true;
  await price(page).fill('52');
  await press(page, 'Marcar como agotado');
  await save(page);
  await expect(dishPanel(page)).toHaveCount(0);
  await expect(dishRow(page, name)).toContainText('$52.00', { timeout: 2000 });
});

test('a lost save that went in, then an archive that did not: it says it was not archived', async ({
  page,
}) => {
  const server = await realRules(page);
  const name = unique('Dudoso');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await price(page).fill('52');
  await loseOnePatch(page, (body) => server.patch(id, body));
  await page.route(DISH, (route) =>
    route.request().method() === 'DELETE' ? route.abort('connectionreset') : route.fallback(),
  );
  await save(page);
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await press(page, 'Archivar');
  await press(page, 'Sí, archivar');
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await save(page);
  await expect(alert(page)).toContainText('No se archivó');
});

test('the same price for every location, its answer lost: closing says it was saved', async ({
  page,
}) => {
  const server = await realRules(page, true);
  const name = unique('Para todas');
  const [id = ''] = await makeDishes(page, [name]);
  await server.patch(id, { price: 5200, location_id: POLANCO });
  await openMenu(page);
  await openDish(page, name);
  await loseOnePatch(page, (body) => server.patch(id, body));
  await price(page).fill('45');
  await save(page);
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await press(page, 'Cerrar');
  await said(page, `“${name}” se guardó.`);
  expect((await server.read(id, POLANCO)).price).toBe(4500);
});

test('a price and the sold-out mark changed by someone else are both told', async ({ page }) => {
  const server = await realRules(page);
  const name = unique('Los dos');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await price(page).fill('50');
  await press(page, 'Marcar como agotado');
  await server.patch(id, { price: 6000, is_available: false });
  await save(page);
  await expect(alert(page)).toContainText('El platillo y su “Agotado” cambiaron');
  await expect(price(page)).toHaveValue('50');
  expect(server.sent).toEqual([]);
});

test('“Agotado” cannot be read before saving: it says that nothing was saved', async ({ page }) => {
  const server = await realRules(page);
  const name = unique('Sin leer');
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await page.route(DISH, (route) =>
    route.request().method() === 'GET' ? route.abort('internetdisconnected') : route.fallback(),
  );
  await press(page, 'Marcar como agotado');
  await save(page);
  await expect(alert(page)).toContainText('no se guardó nada');
  expect(server.sent).toEqual([]);
});

test('an archive that never arrived is not told as saved', async ({ page }) => {
  await realRules(page);
  const name = unique('Se queda');
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await page.route(DISH, (route) =>
    route.request().method() === 'DELETE' ? route.abort('connectionreset') : route.fallback(),
  );
  await press(page, 'Archivar');
  await press(page, 'Sí, archivar');
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await save(page);
  await expect(alert(page)).toContainText('No se archivó');
  await expect(saidSaved(page)).toHaveCount(0);
});

test('a dish archived by someone else is not told as saved', async ({ page }) => {
  const server = await realRules(page);
  const name = unique('Archivado');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await price(page).fill('52');
  await server.patch(id, { is_active: false });
  await save(page);
  await said(page, `“${name}” ya no está en el menú`);
  await expect(dishPanel(page)).toHaveCount(0);
  await expect(saidSaved(page)).toHaveCount(0);
});

test('a category made by someone else shows after the dish is read again', async ({ page }) => {
  const server = await realRules(page);
  const name = unique('Movido');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  const category = await post(page, '/menu/categories', { name: unique('Antojos') });
  await server.patch(id, { category_id: category.id });
  await price(page).fill('52');
  await save(page);
  await expect(alert(page)).toContainText(CHANGED);
  await expect(page.getByLabel('Categoría', { exact: true })).toHaveValue(category.id);
});

test('a new category whose answer was lost is listed once', async ({ page }) => {
  await realRules(page);
  const name = unique('Con categoría');
  const category = unique('Antojos');
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  let kept: string | null = null;
  await page.route(
    (url) => url.pathname === '/v1/menu/categories',
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      if (kept !== null)
        return route.fulfill({ status: 201, contentType: 'application/json', body: kept });
      kept = await (await route.fetch()).text();
      return route.abort('connectionreset');
    },
  );
  await page.route(DISH, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill(failure(422, 'validation_error', 'Revisa los datos.'))
      : route.fallback(),
  );
  const options = page.getByLabel('Categoría', { exact: true }).locator('option', {
    hasText: category,
  });
  await page.getByLabel('Categoría', { exact: true }).selectOption('__new__');
  await page.getByLabel('Nombre de la categoría').fill(category);
  await save(page);
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await expect(options).toHaveCount(1); // the list was read again, with it
  await save(page);
  await expect(alert(page)).toContainText('Revisa los datos');
  await expect(options).toHaveCount(1);
});

for (const how of ['401', '429', 'cut short'] as const)
  for (const renamed of [false, true])
    test(`a copy that was stored is one dish: ${how}${renamed ? ', renamed since' : ''}`, async ({
      page,
    }) => {
      const name = unique('Copiado');
      await makeDishes(page, [name]);
      await openMenu(page);
      await openDish(page, name);
      await press(page, 'Duplicar');
      const kept = new Map<string, string>();
      let tries = 0;
      await page.route(
        (url) => url.pathname === '/v1/menu/items',
        async (route) => {
          if (route.request().method() !== 'POST') return route.fallback();
          tries += 1;
          if (tries === 2 && how !== 'cut short')
            return route.fulfill(
              how === '401'
                ? failure(401, 'session_expired', 'Espera un momento.')
                : failure(429, 'rate_limited', 'Espera un momento.'),
            );
          const key = (await route.request().headerValue('idempotency-key')) ?? '';
          const body = kept.get(key) ?? (await (await route.fetch()).text());
          kept.set(key, body);
          if (tries === 1 && how !== 'cut short') return route.abort('connectionreset');
          return route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: tries === 1 ? body.slice(0, 40) : body,
          });
        },
      );
      await press(page, 'Crear platillo');
      await expect(alert(page)).toBeVisible();
      if (renamed) await page.getByLabel('Nombre', { exact: true }).fill(`${name} bis`);
      if (how !== 'cut short') {
        await press(page, 'Crear platillo');
        await expect(alert(page)).toContainText('Espera un momento.');
      }
      await press(page, 'Crear platillo');
      await expect(dishPanel(page)).toHaveCount(0);
      const answer = await page.request.get(`/v1/menu/items?q=${encodeURIComponent(name)}`, {
        headers: OWNER,
      });
      const names = ((await answer.json()) as List).items.map((d) => d.name).sort();
      expect(names).toEqual([name, renamed ? `${name} bis` : `${name} (copia)`].sort());
    });

test('a dish sent to one location with no answer keeps that location', async ({ page }) => {
  await realRules(page, true);
  await page.route(
    (url) => url.pathname === '/v1/me',
    async (route) => {
      const answer = await route.fetch();
      const me = (await answer.json()) as Body;
      await route.fulfill({ response: answer, json: { ...me, all_locations: false } });
    },
  );
  await page.route(
    (url) => url.pathname === '/v1/menu/items',
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const { location_id: at } = route.request().postDataJSON() as Body;
      return at === undefined
        ? route.fulfill(failure(403, 'forbidden', 'No tienes permiso.'))
        : route.abort('connectionreset');
    },
  );
  await openMenu(page);
  await newDish(page);
  await fillDish(page, unique('En Centro'), '40');
  await press(page, 'Crear platillo');
  const place = dishPanel(page).locator('select').filter({ hasText: 'Polanco' });
  await place.selectOption(CENTRO);
  await expect(place).toBeEnabled();
  await press(page, 'Crear platillo');
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await expect(place).toBeDisabled();
});

test('a name with one very long word leaves “Cerrar” on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const name = `${unique('Largo')}${'x'.repeat(60)}`;
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await expect(page.getByRole('button', { name: 'Cerrar', exact: true })).toBeInViewport({
    ratio: 1,
  });
});

/** A dish at $50 with its recipe, half saved (`change` went in, the recipe was refused). */
async function halfSaved(page: Page, change: () => Promise<void>, twoPlaces = false) {
  const server = await realRules(page, twoPlaces);
  const name = unique('A medias');
  const meat = `Suadero ${name.slice(-5)}`;
  const [id = ''] = await makeDishes(page, [name], { price: 5000 });
  const send = async (path: string, data: object) =>
    (await (await page.request.post(`/v1${path}`, { headers: OWNER, data })).json()) as Dish;
  const made = await send('/ingredients', { name: meat, base_unit: 'g', unit_cost: '0.1' });
  const salt = await send('/ingredients', {
    name: `Sal ${meat}`,
    base_unit: 'g',
    unit_cost: '0.1',
  });
  await send('/recipes', {
    target_kind: 'menu_item',
    target_id: id,
    yield_qty: '1',
    lines: [{ ingredient_id: made.id, qty: '100', unit: 'g' }],
  });
  await openMenu(page, 'dueño');
  await openDish(page, name);
  const tab = async (to: string) => {
    await dishPanel(page).getByRole('tab', { name: to }).click();
    await animationsEnded(page);
  };
  await change();
  await tab('Receta');
  await dishPanel(page).getByLabel('Agregar insumo').fill(`5 g ${salt.name}`);
  await page.keyboard.press('Enter');
  let refused = false;
  await page.route('**/v1/recipes', (route) => {
    if (refused || route.request().method() !== 'POST') return route.fallback();
    refused = true;
    return route.fulfill(failure(422, 'x', 'No se pudo por esto.'));
  });
  await save(page);
  await expect(alert(page)).toContainText(`“${name}” se guardó. La receta no se guardó.`);
  await tab('Datos');
  return { server, id, name, tab, salt: salt.name };
}
const SENT_BEFORE = 'Lo que mandaste antes sí se guardó.';

test('after a half save, a 409 for the price of someone else: that dish is not said to be saved', async ({
  page,
}) => {
  const { server, id, name, tab, salt } = await halfSaved(page, () => price(page).fill('60'));
  // the first retry takes in the dish as it was saved
  await server.patch(id, { price: 6500 });
  await save(page);
  await expect(alert(page)).toContainText(CHANGED);
  await price(page).fill('55');
  await server.patch(id, { price: 7000 });
  await save(page);
  await expect(alert(page)).toContainText(CHANGED);
  await tab('Receta');
  await press(page, `Quitar ${salt}`);
  await tab('Datos');
  await price(page).fill('60');
  await press(page, 'Cerrar');
  await press(page, 'Salir sin guardar');
  await said(page, `${SENT_BEFORE} Lo demás no se guardó.`);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: name })).toHaveCount(0);
  expect((await server.read(id)).price).toBe(7000);
});

test('after a half save, "Agotado" put back by hand is not said to be saved', async ({ page }) => {
  const { server, id, name } = await halfSaved(page, () => press(page, 'Marcar como agotado'));
  await press(page, 'Volver a vender');
  await press(page, 'Cerrar');
  await press(page, 'Salir sin guardar');
  await said(page, `${SENT_BEFORE} Lo demás no se guardó.`);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: name })).toHaveCount(0);
  expect((await server.read(id)).is_available).toBe(false);
});

for (const how of ['closed', 'saved'])
  test(`after a half save, a price for every location that one of them no longer has is not said to be saved (${how})`, async ({
    page,
  }) => {
    const { server, id, name, tab, salt } = await halfSaved(
      page,
      () => price(page).fill('60'),
      true,
    );
    await server.patch(id, { price: 7500, location_id: POLANCO });
    await save(page);
    await expect(alert(page)).toContainText(CHANGED);
    await expect(alert(page)).not.toContainText(name);
    if (how === 'closed') {
      await tab('Receta');
      await press(page, `Quitar ${salt}`);
      await press(page, 'Cerrar');
      await said(page, `${SENT_BEFORE} Lo demás no se guardó.`);
      await expect(page.locator('[data-sonner-toast]').filter({ hasText: name })).toHaveCount(0);
      expect((await server.read(id, POLANCO)).price).toBe(7500);
      return;
    }
    // told of it, the person saves again: the price is for every location
    await save(page);
    await said(page, `“${name}” se guardó`);
    for (const at of [CENTRO, POLANCO]) expect((await server.read(id, at)).price).toBe(6000);
  });

/** A new dish at $50 with an ingredient typed. */
async function newWithRecipe(page: Page, twoPlaces: boolean) {
  const server = await realRules(page, twoPlaces);
  const salt = unique('Sal');
  await page.request.post('/v1/ingredients', {
    headers: OWNER,
    data: { name: salt, base_unit: 'g', unit_cost: '0.1' },
  });
  await openMenu(page, 'dueño');
  await newDish(page);
  const name = unique('Nuevo');
  await fillDish(page, name, '50');
  const recipe = async () => {
    await dishPanel(page).getByRole('tab', { name: 'Receta' }).click();
    await animationsEnded(page);
    await dishPanel(page).getByLabel('Agregar insumo').fill(`5 g ${salt}`);
    await page.keyboard.press('Enter');
  };
  const find = async () => {
    const list = await page.request.get(`/v1/menu/items?q=${encodeURIComponent(name)}`, {
      headers: OWNER,
    });
    return ((await list.json()) as List).items[0]?.id ?? '';
  };
  return { server, salt, name, recipe, find };
}

test('a new dish half saved: its price for every location is not said to be saved when one has another', async ({
  page,
}) => {
  const { server, salt, name, recipe, find } = await newWithRecipe(page, true);
  await recipe();
  let refused = false;
  await page.route('**/v1/recipes', (route) => {
    if (refused || route.request().method() !== 'POST') return route.fallback();
    refused = true;
    return route.fulfill(failure(422, 'x', 'No se pudo por esto.'));
  });
  await press(page, 'Crear platillo');
  await expect(alert(page)).toContainText('La receta no se guardó.');
  await server.patch(await find(), { price: 7500, location_id: POLANCO });
  await save(page);
  await expect(alert(page)).toContainText(CHANGED);
  await press(page, `Quitar ${salt}`);
  await press(page, 'Cerrar');
  await said(page, `${SENT_BEFORE} Lo demás no se guardó.`);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: name })).toHaveCount(0);
});

test('a new dish with the IVA of the restaurant whose answer is lost is told as saved, whole', async ({
  page,
}) => {
  const { salt, name, recipe } = await newWithRecipe(page, false);
  await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('');
  let lose = true;
  await page.route(
    (url) => url.pathname === '/v1/menu/items',
    async (route) => {
      if (route.request().method() !== 'POST' || !lose) return route.fallback();
      lose = false;
      await route.fetch();
      return route.abort('connectionreset');
    },
  );
  await press(page, 'Crear platillo');
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await recipe();
  await press(page, 'Cerrar');
  await press(page, 'Salir sin guardar');
  await expect(alert(page)).toContainText(`“${name}” se guardó.`);
  await press(page, `Quitar ${salt}`);
  await press(page, 'Cerrar');
  await said(page, `“${name}” se guardó.`);
  await expect(page.getByText('Lo demás no se guardó')).toHaveCount(0);
});

test('“Como el restaurante” over that same rate, half saved, is told as saved', async ({
  page,
}) => {
  const { name, tab, salt } = await halfSaved(page, async () => {
    await page.getByLabel('IVA', { exact: true }).selectOption('');
  });
  await page.route('**/v1/recipes/**', (route) =>
    route.request().method() === 'GET'
      ? route.fallback()
      : route.fulfill(failure(422, 'x', 'No se pudo por esto.')),
  );
  await page.route('**/v1/recipes', (route) =>
    route.request().method() === 'GET'
      ? route.fallback()
      : route.fulfill(failure(422, 'x', 'No se pudo por esto.')),
  );
  await save(page);
  await expect(alert(page)).toContainText('La receta no se guardó.');
  await tab('Receta');
  await press(page, `Quitar ${salt}`);
  await press(page, 'Cerrar');
  await said(page, `“${name}” se guardó.`);
  await expect(page.getByText('Lo demás no se guardó')).toHaveCount(0);
});
