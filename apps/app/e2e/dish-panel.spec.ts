import { AxeBuilder } from '@axe-core/playwright';
import type { Route } from '@playwright/test';
import { dishPanel, fillDish, newDish, openDish, openMenu, said } from './menu-helpers';
import { makeDishes, OWNER, unique } from './r6-helpers';
import { expect, type Page, test } from './scoped';
import { animationsEnded, openPlace, signInDemo } from './shell-helpers';

/**
 * The tab "Receta" of a dish's panel and its live cost (#2066), against the mock, in a storeroom
 * of this test's own. The cost against the real server is `recipeRules.test.ts` and
 * `test_recipe_cost_cases_db.py`, from the same recipes.
 */
type Row = Record<string, unknown> & { id: string };
const summary = (page: Page) => dishPanel(page).getByRole('group', { name: 'Resumen' });
const lines = (page: Page) =>
  dishPanel(page).getByRole('list', { name: 'Ingredientes de la receta' }).getByRole('listitem');
const search = (page: Page) => dishPanel(page).getByLabel('Agregar insumo');
const alert = (page: Page) => dishPanel(page).getByRole('alert');
const saveButton = (page: Page) =>
  dishPanel(page).getByRole('button', { name: /^(Guardar cambios|Crear platillo)$/ });
const CHANGED = 'Esta receta cambió desde que la viste';
const LOST = 'No llegó la respuesta de la receta';

async function toRecipe(page: Page) {
  await dishPanel(page).getByRole('tab', { name: 'Receta' }).click();
  await animationsEnded(page); // the view that leaves is a copy, with the same words
  await expect(dishPanel(page).getByLabel('Porciones que salen')).toBeVisible();
  await expect(dishPanel(page).getByLabel('Nombre', { exact: true })).toBeHidden();
}
async function api<T = Row>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const answer = await page.request.fetch(`/v1${path}`, { method, headers: OWNER, data });
  expect(answer.ok(), await answer.text()).toBe(true);
  return (await answer.json()) as T;
}
/** Pesos per gram; null: no price yet. */
const stock = (page: Page, name: string, unit_cost: string | null, extra: object = {}) =>
  api(page, 'POST', '/ingredients', { name, base_unit: 'g', unit_cost, ...extra });
const giveRecipe = (page: Page, dish: string, of: readonly [string, string][], portions = '1') =>
  api(page, 'POST', '/recipes', {
    target_kind: 'menu_item',
    target_id: dish,
    yield_qty: portions,
    lines: of.map(([ingredient_id, qty]) => ({ ingredient_id, qty, unit: 'g' })),
  });
const recipeOf = async (page: Page, dish: string) =>
  (
    await api<{ items: (Row & { target_id: string; lines: Row[]; yield_qty: string })[] }>(
      page,
      'GET',
      `/recipes?target_kind=menu_item&target_id=${dish}`,
    )
  ).items.find((r) => r.target_id === dish);
const dishesNamed = async (page: Page, name: string) =>
  (await api<{ items: Row[] }>(page, 'GET', `/menu/items?q=${encodeURIComponent(name)}`)).items;
async function costOf(page: Page, dish: string) {
  const [place] = (await api<{ items: Row[] }>(page, 'GET', '/locations')).items;
  return api<{ cost: number | null; margin: number | null }>(
    page,
    'GET',
    `/costing/dishes/${dish}?location_id=${place?.id ?? ''}`,
  );
}

/** The next request like this does what `answer` says; the ones after it go through. */
async function once(
  page: Page,
  method: string,
  path: RegExp,
  answer: (route: Route) => Promise<void>,
) {
  let done = false;
  await page.route(
    (url) => path.test(url.pathname),
    async (route) => {
      if (done || route.request().method() !== method) return route.fallback();
      done = true;
      return answer(route);
    },
  );
}
/** It is stored, and its answer does not come back. */
const storedButLost = async (route: Route) => {
  await route.fetch();
  await route.abort();
};
const RECIPES = /\/v1\/recipes$/;
const INGREDIENT = /\/v1\/ingredients\/[0-9a-f-]{36}$/;

/** What so many grams cost at $100 the kilo. */
const COSTS: Record<string, string> = {
  '100': '$10.00',
  '1000': '$100.00',
  '12345.678': '$1,234.57',
};
/** A dish of $50 with a recipe of one ingredient, open on Receta. */
async function openWithRecipe(page: Page, qty = '100') {
  const name = unique('Con receta');
  const meat = `Suadero ${name.slice(-5)}`;
  const [dish = ''] = await makeDishes(page, [name], { price: 5000, tax_rate: '0.16' });
  const made = await stock(page, meat, '0.1');
  await giveRecipe(page, dish, [[made.id, qty]]);
  await openMenu(page, 'dueño');
  await openDish(page, name);
  await toRecipe(page);
  await expect(summary(page)).toContainText(COSTS[qty] ?? '');
  return { dish, name, meat, made };
}
const qtyOf = (page: Page, name: string) => dishPanel(page).getByLabel(`Cantidad de ${name}`);

test('C1: a new dish with its recipe: the cost follows what is typed and is the one the server gives', async ({
  page,
}) => {
  const name = unique('Taco');
  await stock(page, 'Suadero de prueba', '0.17', { yield_pct: '100' });
  await openMenu(page, 'dueño');
  await newDish(page);
  await expect(summary(page)).toContainText('Sin receta');
  await fillDish(page, name, '28');
  await toRecipe(page);
  await search(page).fill('suadero de prueba');
  await search(page).press('Enter');
  await expect(qtyOf(page, 'Suadero de prueba')).toBeFocused();
  await expect(summary(page)).toContainText('Incompleto');
  await page.keyboard.type('10');
  await expect(summary(page)).toContainText('$1.70');
  await page.keyboard.type('5');
  await expect(summary(page)).toContainText('$17.85');
  await expect(summary(page)).toContainText('$6.29'); // 24.14 without IVA, less the cost
  await page.keyboard.press('Enter');
  await expect(search(page)).toBeFocused();
  // the other tab shows the same, and follows the price
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Precio con IVA').fill('58');
  await expect(summary(page)).toContainText('$32.15');
  await page.getByLabel('Precio con IVA').fill('28');
  await saveButton(page).click();
  await said(page, `“${name}” quedó en el menú.`);
  await expect(dishPanel(page)).toHaveCount(0);
  const [dish] = await dishesNamed(page, name);
  expect(await costOf(page, dish?.id ?? '')).toMatchObject({ cost: 1785, margin: 629 });
});

test('C2: 80 g of what is used at 80 % cost the 100 g that were bought', async ({ page }) => {
  await stock(page, 'Arrachera de prueba', '0.289', { yield_pct: '80' });
  const name = unique('Merma');
  const [dish = ''] = await makeDishes(page, [name], { price: 8500, tax_rate: '0.16' });
  await openMenu(page, 'dueño');
  await openDish(page, name);
  await toRecipe(page);
  await search(page).fill('80 g arrachera de prueba');
  await search(page).press('Enter');
  await expect(search(page)).toBeFocused(); // the quantity was already written
  await expect(lines(page)).toContainText('$289.00 / kg · se aprovecha 80 %');
  await expect(summary(page)).toContainText('$28.90');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await costOf(page, dish)).cost).toBe(2890);
});

test('C3: a recipe for four gives the cost and the profit of one portion', async ({ page }) => {
  const { dish, name } = await openWithRecipe(page, '1000');
  await dishPanel(page).getByLabel('Porciones que salen').fill('4');
  await expect(summary(page)).toContainText('Costo por porción$25.00');
  await expect(summary(page)).toContainText('Utilidad por porción$18.10');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect(await costOf(page, dish)).toMatchObject({ cost: 2500, margin: 1810 });
});

test('C4: with an ingredient that has no price the cost is "Incompleto" until it is typed there', async ({
  page,
}) => {
  const herb = await stock(page, 'Epazote de prueba', null);
  const { dish, name } = await openWithRecipe(page);
  await search(page).fill('epazote de prueba');
  await search(page).press('Enter');
  await page.keyboard.type('10');
  await expect(summary(page)).toContainText('Incompleto');
  await expect(summary(page)).toContainText('Utilidad—');
  await expect(summary(page).locator('.grow-bar')).toHaveCount(0);
  await dishPanel(page).getByLabel('Precio de Epazote de prueba por kg').fill('200');
  await expect(summary(page)).toContainText('$12.00');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await api(page, 'GET', `/ingredients/${herb.id}`)).current_cost).toBe('0.2');
  expect((await costOf(page, dish)).cost).toBe(1200);
});
test('C5: the recipe fails after the dish: it says what was saved, and a retry makes no other dish', async ({
  page,
}) => {
  const name = unique('A medias');
  await stock(page, 'Queso de prueba', '0.12');
  await openMenu(page, 'dueño');
  await newDish(page);
  await fillDish(page, name, '50');
  await toRecipe(page);
  await search(page).fill('60 g queso de prueba');
  await search(page).press('Enter');
  await once(page, 'POST', RECIPES, (route) =>
    route.fulfill({
      status: 422,
      json: { error: { code: 'x', message: 'x', message_es: 'No se pudo por esto.' } },
    }),
  );
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(
    `“${name}” se guardó. La receta no se guardó. No se pudo por esto.`,
  );
  await expect(qtyOf(page, 'Queso de prueba')).toHaveValue('60');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  await expect(dishPanel(page)).toHaveCount(0);
  const made = await dishesNamed(page, name);
  expect(made).toHaveLength(1);
  expect((await recipeOf(page, made[0]?.id ?? ''))?.lines).toHaveLength(1);
});

test('C5: a changed dish whose recipe is refused blames nobody, and is saved on the retry', async ({
  page,
}) => {
  const { dish, name, meat } = await openWithRecipe(page);
  await qtyOf(page, meat).fill('150');
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Precio con IVA').fill('60');
  await once(page, 'POST', RECIPES, (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: 'forbidden', message: 'x', message_es: 'No puedes.' } },
    }),
  );
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(`“${name}” se guardó. La receta no se guardó. No puedes.`);
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('150');
  expect((await api(page, 'GET', `/menu/items/${dish}`)).price).toBe(6000);
});

test('closing after the recipe was refused says that only the dish was saved', async ({ page }) => {
  const { name, meat } = await openWithRecipe(page);
  await qtyOf(page, meat).fill('150');
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Precio con IVA').fill('60');
  await once(page, 'POST', RECIPES, (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: 'forbidden', message: 'x', message_es: 'No puedes.' } },
    }),
  );
  await saveButton(page).click();
  await expect(alert(page)).toContainText('No puedes.');
  await dishPanel(page).getByRole('button', { name: 'Cerrar' }).click();
  await dishPanel(page).getByRole('button', { name: 'Salir sin guardar' }).click();
  await said(page, `“${name}” se guardó. Lo demás no se guardó.`);
});

for (const [how, answer] of [
  ['cut', storedButLost],
  [
    "answered by a proxy's page",
    async (route: Route) => {
      await route.fetch();
      await route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Not found</h1>' });
    },
  ],
] as const)
  test.describe(`a recipe that was stored, its answer ${how}`, () => {
    test('tried again, it is saved once and nobody is blamed', async ({ page }) => {
      const { dish, name, meat } = await openWithRecipe(page);
      const sent: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/v1/recipes'))
          sent.push(r.url());
      });
      await once(page, 'POST', RECIPES, answer);
      await qtyOf(page, meat).fill('150');
      await saveButton(page).click();
      await expect(alert(page)).toContainText(LOST);
      await saveButton(page).click();
      await said(page, `“${name}” se guardó.`);
      expect(sent).toHaveLength(1);
      expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('150');
    });

    test('put back and saved, the server ends with what the panel says', async ({ page }) => {
      const { dish, name, meat } = await openWithRecipe(page);
      await once(page, 'POST', RECIPES, answer);
      await qtyOf(page, meat).fill('150');
      await saveButton(page).click();
      await expect(alert(page)).toContainText(LOST);
      await qtyOf(page, meat).fill('100');
      await saveButton(page).click();
      await said(page, `“${name}” se guardó.`);
      expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('100');
    });

    test('put back and closed, it says that the save went in', async ({ page }) => {
      const { meat } = await openWithRecipe(page);
      await once(page, 'POST', RECIPES, answer);
      await qtyOf(page, meat).fill('150');
      await saveButton(page).click();
      await expect(alert(page)).toContainText(LOST);
      await qtyOf(page, meat).fill('100');
      await dishPanel(page).getByRole('button', { name: 'Cerrar' }).click();
      await expect(alert(page)).toContainText('Lo que mandaste antes sí se guardó');
    });
  });

test('a recipe with no answer and no way to read it: it does not say saved, and closes at the second try', async ({
  page,
}) => {
  const { meat } = await openWithRecipe(page);
  await once(page, 'POST', RECIPES, storedButLost);
  await qtyOf(page, meat).fill('150');
  await saveButton(page).click();
  await expect(alert(page)).toContainText(LOST);
  await page.route(
    (url) => url.pathname.endsWith('/v1/recipes'),
    (route) => route.abort(),
  );
  await saveButton(page).click();
  await expect(alert(page)).toContainText('Sigue sin saberse si se guardó la receta.');
  await qtyOf(page, meat).fill('100');
  await dishPanel(page).getByRole('button', { name: 'Cerrar' }).click();
  await expect(alert(page)).toContainText('Sigue sin saberse si se guardó la receta.');
  await dishPanel(page).getByRole('button', { name: 'Cerrar' }).click();
  await expect(dishPanel(page)).toHaveCount(0);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
});

/** A dish open with an ingredient that has no price, its price typed and its answer lost. */
async function losePrice(page: Page) {
  const herb = await stock(page, 'Hoja santa de prueba', null);
  const opened = await openWithRecipe(page);
  await search(page).fill('10 g hoja santa de prueba');
  await search(page).press('Enter');
  const field = dishPanel(page).getByLabel('Precio de Hoja santa de prueba por kg');
  await field.fill('200');
  await once(page, 'PATCH', INGREDIENT, storedButLost);
  await saveButton(page).click();
  await expect(alert(page)).toContainText(
    'No llegó la respuesta del precio de Hoja santa de prueba',
  );
  const now = async () => (await api(page, 'GET', `/ingredients/${herb.id}`)).current_cost;
  return { ...opened, field, now };
}

test('a price whose answer is lost, corrected and refused once: nobody is blamed and the last one stays', async ({
  page,
}) => {
  const { name, field, now } = await losePrice(page);
  await field.fill('250');
  await once(page, 'PATCH', INGREDIENT, (route) => route.abort());
  await saveButton(page).click();
  await expect(alert(page)).toContainText('No llegó la respuesta del precio');
  expect(await now()).toBe('0.2');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect(await now()).toBe('0.25');
});

test('a price whose answer is lost, then cleared: it says that it was saved, and at how much', async ({
  page,
}) => {
  const { name, field, now } = await losePrice(page);
  await field.fill('');
  await saveButton(page).click();
  await expect(alert(page)).toContainText(
    'El precio de Hoja santa de prueba se guardó: $200.00. Revisa',
  );
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect(await now()).toBe('0.2');
});

test('closing after a price whose answer is lost says that the recipe was not saved', async ({
  page,
}) => {
  const { dish } = await losePrice(page);
  await dishPanel(page).getByRole('button', { name: 'Cerrar' }).click();
  await dishPanel(page).getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(alert(page)).toHaveText(
    'El precio de Hoja santa de prueba se guardó: $200.00. Guarda otra vez para dejarlo como lo ves aquí, o cierra.',
  );
  expect((await recipeOf(page, dish))?.lines).toHaveLength(1);
});

test('an ingredient that someone else priced meanwhile keeps that price, and it is told', async ({
  page,
}) => {
  const herb = await stock(page, 'Hierba de prueba', null);
  const { dish, name } = await openWithRecipe(page);
  await search(page).fill('10 g hierba de prueba');
  await search(page).press('Enter');
  await dishPanel(page).getByLabel('Precio de Hierba de prueba por kg').fill('200');
  await api(page, 'PATCH', `/ingredients/${herb.id}`, {
    unit_cost: '0.3',
    version: herb.version,
  });
  await saveButton(page).click();
  await expect(alert(page)).toContainText('Hierba de prueba ya tiene otro precio: $300.00.');
  expect((await recipeOf(page, dish))?.lines).toHaveLength(1);
  await expect(summary(page)).toContainText('$13.00');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await costOf(page, dish)).cost).toBe(1300);
});

const DISH = /\/v1\/menu\/items\/[0-9a-f-]{36}$/;
const refuse = (route: Route) =>
  route.fulfill({
    status: 422,
    json: { error: { code: 'x', message: 'x', message_es: 'No se pudo por esto.' } },
  });
const HERB = 'El precio de Hoja santa de prueba se guardó: $200.00.';
const close = (page: Page) => dishPanel(page).getByRole('button', { name: 'Cerrar' }).click();
const leaveAnyway = (page: Page) =>
  dishPanel(page).getByRole('button', { name: 'Salir sin guardar' }).click();
/** The dish at $60 and 150 g of its meat, with the recipe about to be refused. */
async function halfSave(page: Page) {
  const opened = await openWithRecipe(page);
  await qtyOf(page, opened.meat).fill('150');
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Precio con IVA').fill('60');
  await once(page, 'POST', RECIPES, refuse);
  await saveButton(page).click();
  await expect(alert(page)).toContainText('No se pudo por esto.');
  return opened;
}

test('a cost that someone else changed while the recipe was typed is shown before it is saved', async ({
  page,
}) => {
  const { dish, name, meat, made } = await openWithRecipe(page);
  await qtyOf(page, meat).fill('150');
  await expect(summary(page)).toContainText('$28.10');
  await api(page, 'PATCH', `/ingredients/${made.id}`, { unit_cost: '0.5', version: made.version });
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(
    'El costo cambió mientras editabas: ahora es $75.00. Revisa y guarda otra vez.',
  );
  await expect(summary(page)).toContainText('$75.00');
  await expect(qtyOf(page, meat)).toHaveValue('150');
  expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('100');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await costOf(page, dish)).cost).toBe(7500);
});
test('a salsa that someone else changed, with only the price of the dish typed: the new cost is shown', async ({
  page,
}) => {
  const { dish, name, made } = await openWithRecipe(page);
  const salsa = await stock(page, 'Salsa de prueba', null);
  const makeSalsa = (qty: string) =>
    api(page, 'POST', '/recipes', {
      target_kind: 'ingredient',
      target_id: salsa.id,
      yield_qty: '100',
      lines: [{ ingredient_id: made.id, qty, unit: 'g' }],
    });
  await makeSalsa('100');
  await giveRecipe(page, dish, [[salsa.id, '100']]);
  await page.reload();
  await openMenu(page, 'dueño');
  await openDish(page, name);
  await toRecipe(page);
  await expect(summary(page)).toContainText('$10.00');
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Precio con IVA').fill('40');
  await makeSalsa('500');
  await saveButton(page).click();
  await expect(alert(page)).toContainText('El costo cambió mientras editabas: ahora es $50.00.');
  expect((await api(page, 'GET', `/menu/items/${dish}`)).price).toBe(5000);
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await api(page, 'GET', `/menu/items/${dish}`)).price).toBe(4000);
});

for (const half of [false, true])
  test(`a dish that someone else archived${half ? ' after a half save' : ''}: it is told and the recipe typed stays`, async ({
    page,
  }) => {
    const opened = half ? await halfSave(page) : await openWithRecipe(page);
    const { dish, name, meat } = opened;
    if (!half) await qtyOf(page, meat).fill('150');
    await api(page, 'PATCH', `/menu/items/${dish}`, {
      is_active: false,
      version: (await api(page, 'GET', `/menu/items/${dish}`)).version,
    });
    await saveButton(page).click();
    await expect(alert(page)).toHaveText(
      half
        ? `“${name}” se guardó. “${name}” ya no está en el menú: se archivó mientras lo editabas. Lo demás no se guardó.`
        : `“${name}” ya no está en el menú: se archivó mientras lo editabas. Tus cambios no se guardaron.`,
    );
    await animationsEnded(page);
    await expect(qtyOf(page, meat)).toHaveValue('150');
    expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('100');
  });

test('a price whose answer is lost and its line removed: only the price was saved', async ({
  page,
}) => {
  const { meat } = await losePrice(page);
  await dishPanel(page).getByRole('button', { name: 'Quitar Hoja santa de prueba' }).click();
  await expect(qtyOf(page, meat)).toHaveValue('100');
  await saveButton(page).click();
  await said(page, HERB);
  await expect(page.locator('[data-sonner-toast]')).not.toContainText('Con receta');
});
test('the same, closed', async ({ page }) => {
  await losePrice(page);
  await dishPanel(page).getByRole('button', { name: 'Quitar Hoja santa de prueba' }).click();
  await close(page);
  await said(page, HERB);
  await expect(page.locator('[data-sonner-toast]')).not.toContainText('Con receta');
});
test('a price whose answer is lost, corrected, closed and cleared: each time it says what the server has', async ({
  page,
}) => {
  const { field, now } = await losePrice(page);
  await field.fill('250');
  await close(page);
  await leaveAnyway(page);
  await expect(alert(page)).toContainText(HERB);
  await expect(field).toHaveValue('250');
  await field.fill('');
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(`${HERB} Revisa y guarda otra vez.`);
  await expect(summary(page)).toContainText('$12.00');
  expect(await now()).toBe('0.2');
});
test('a dish that was stored with its answer lost, and then the recipe is refused twice: every notice says that the dish was saved', async ({
  page,
}) => {
  const { name, meat } = await openWithRecipe(page);
  await qtyOf(page, meat).fill('150');
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Precio con IVA').fill('60');
  await once(page, 'PATCH', DISH, storedButLost);
  await saveButton(page).click();
  await expect(alert(page)).toContainText('No llegó la respuesta');
  await page.route(
    (url) => url.pathname.endsWith('/v1/recipes'),
    (route) => (route.request().method() === 'POST' ? refuse(route) : route.fallback()),
  );
  const said2 = `“${name}” se guardó. La receta no se guardó. No se pudo por esto.`;
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(said2);
  await saveButton(page).click();
  await expect(saveButton(page)).toBeEnabled();
  await expect(alert(page)).toHaveText(said2);
  await close(page);
  await leaveAnyway(page);
  await said(page, `“${name}” se guardó. Lo demás no se guardó.`);
});
test('a price that was stored with its answer lost, and then the recipe is refused: the notice has both', async ({
  page,
}) => {
  await losePrice(page);
  await once(page, 'POST', RECIPES, refuse);
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(`${HERB} La receta no se guardó. No se pudo por esto.`);
});
test('a half save and then no network: nothing is said to be in doubt', async ({ page }) => {
  const { name } = await halfSave(page);
  await page.route('**/v1/**', (route) => route.abort());
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(
    `“${name}” se guardó. Lo demás no se guardó. Intenta de nuevo.`,
  );
  await close(page);
  await leaveAnyway(page);
  await said(page, `“${name}” se guardó. Lo demás no se guardó.`);
});
for (const [how, answer, notice] of [
  ['refused', refuse, 'El precio de Laurel de prueba no se guardó. No se pudo por esto.'],
  [
    'lost',
    storedButLost,
    'No llegó la respuesta del precio de Laurel de prueba: puede que sí se haya guardado. Intenta de nuevo.',
  ],
] as const)
  test(`only a price is typed and it is ${how}: nothing is said of the recipe`, async ({
    page,
  }) => {
    const name = unique('Solo precio');
    const [dish = ''] = await makeDishes(page, [name], { price: 5000, tax_rate: '0.16' });
    const herb = await stock(page, 'Laurel de prueba', null);
    await giveRecipe(page, dish, [[herb.id, '10']]);
    await openMenu(page, 'dueño');
    await openDish(page, name);
    await toRecipe(page);
    await dishPanel(page).getByLabel('Precio de Laurel de prueba por kg').fill('200');
    await once(page, 'PATCH', INGREDIENT, answer);
    await saveButton(page).click();
    await expect(alert(page)).toHaveText(notice);
    await saveButton(page).click();
    await said(page, 'El precio de Laurel de prueba se guardó: $200.00.');
  });

test('a line that the server would refuse is named, and there is no cost for that recipe', async ({
  page,
}) => {
  const { dish, name, made } = await openWithRecipe(page);
  const egg = await stock(page, 'Huevo de prueba', '2', {
    base_unit: 'pza',
    purchase_units: [{ name: 'caja', qty_base: '30' }],
  });
  await api(page, 'POST', '/recipes', {
    target_kind: 'menu_item',
    target_id: dish,
    yield_qty: '1',
    lines: [{ ingredient_id: egg.id, qty: '1', unit: 'caja' }],
  });
  await api(page, 'PATCH', `/ingredients/${egg.id}`, { purchase_units: [], version: egg.version });
  await page.reload();
  await openMenu(page, 'dueño');
  await openDish(page, name);
  await toRecipe(page);
  await expect(summary(page)).toContainText('$60.00'); // the recipe that is saved does cost that
  await dishPanel(page).getByLabel('Porciones que salen').fill('2');
  await expect(summary(page)).toContainText('Incompleto');
  await saveButton(page).click();
  await expect(alert(page)).toHaveText(
    'Huevo de prueba ya no tiene la unidad “caja”: así no se puede guardar la receta.',
  );
  await dishPanel(page).getByLabel('Unidad de Huevo de prueba').selectOption('pza');
  await search(page).fill(`10 g suadero ${name.slice(-5)}`);
  await search(page).press('Enter');
  await expect(summary(page)).toContainText('$1.50');
  await api(page, 'PATCH', `/ingredients/${made.id}`, { is_active: false, version: made.version });
  await saveButton(page).click();
  await expect(alert(page)).toContainText('está archivado: así no se puede guardar la receta.');
  await expect(alert(page)).toContainText('Suadero');
  await expect(summary(page)).toContainText('Incompleto');
});
test('a dish stored with its answer lost and then changed by someone else is not said to be saved as it shows', async ({
  page,
}) => {
  const { dish, name } = await openWithRecipe(page);
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Nombre', { exact: true }).fill(`${name} dos`);
  await page.getByLabel('Precio con IVA').fill('60');
  await once(page, 'PATCH', DISH, storedButLost);
  await saveButton(page).click();
  await expect(alert(page)).toContainText('No llegó la respuesta');
  const { version } = await api(page, 'GET', `/menu/items/${dish}`);
  await api(page, 'PATCH', `/menu/items/${dish}`, { price: 7000, version });
  await close(page);
  await leaveAnyway(page);
  await expect(alert(page)).toHaveText(
    'Lo que mandaste antes sí se guardó. Guarda otra vez para dejarlo como lo ves aquí, o cierra.',
  );
});
for (const [how, last] of [
  ['closed', 'Lo que mandaste antes sí se guardó. Lo demás no se guardó.'],
  ['saved with no network', 'Lo que mandaste antes sí se guardó. Lo demás no se guardó. Intenta'],
] as const)
  test(`a new dish whose price someone else changed after a half save, typed again and ${how}: it is not said to be saved`, async ({
    page,
  }) => {
    const name = unique('Nuevo');
    await stock(page, 'Queso de prueba', '0.12');
    await openMenu(page, 'dueño');
    await newDish(page);
    await fillDish(page, name, '50');
    await toRecipe(page);
    await search(page).fill('60 g queso de prueba');
    await search(page).press('Enter');
    await once(page, 'POST', RECIPES, refuse);
    await saveButton(page).click();
    await expect(alert(page)).toContainText('No se pudo por esto.');
    const [made] = await dishesNamed(page, name);
    const path = `/menu/items/${made?.id ?? ''}`;
    await api(page, 'PATCH', path, { price: 7000, version: made?.version });
    await saveButton(page).click();
    await expect(alert(page)).toContainText('Este platillo cambió desde que lo viste');
    await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
    await animationsEnded(page);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('70.00');
    await page.getByLabel('Precio con IVA').fill('50');
    if (how === 'closed') {
      await close(page);
      await leaveAnyway(page);
      await said(page, last);
    } else {
      await page.route('**/v1/**', (route) => route.abort());
      await saveButton(page).click();
      await expect(alert(page)).toContainText(last);
      await page.unroute('**/v1/**');
    }
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: name })).toHaveCount(0);
    expect((await api(page, 'GET', path)).price).toBe(7000);
  });
test('the price of an ingredient taken out of the recipe is not in the cost of a salsa', async ({
  page,
}) => {
  const herb = await stock(page, 'Hierba de prueba', null);
  const salsa = await stock(page, 'Salsa de prueba', null);
  await api(page, 'POST', '/recipes', {
    target_kind: 'ingredient',
    target_id: salsa.id,
    yield_qty: '100',
    lines: [{ ingredient_id: herb.id, qty: '100', unit: 'g' }],
  });
  await openWithRecipe(page);
  for (const what of ['10 g salsa de prueba', '10 g hierba de prueba']) {
    await search(page).fill(what);
    await search(page).press('Enter');
  }
  await dishPanel(page).getByLabel('Precio de Hierba de prueba por kg').fill('200');
  await expect(summary(page)).toContainText('$14.00');
  await dishPanel(page).getByRole('button', { name: 'Quitar Hierba de prueba' }).click();
  await expect(summary(page)).toContainText('Incompleto'); // that price is not going to be saved
});
test('a changed cost is still told when the dish could not be read with it', async ({ page }) => {
  const { dish, meat, made } = await openWithRecipe(page);
  await qtyOf(page, meat).fill('150');
  await api(page, 'PATCH', `/ingredients/${made.id}`, { unit_cost: '0.5', version: made.version });
  await once(page, 'GET', DISH, (route) => route.abort());
  await saveButton(page).click();
  await expect(alert(page)).toContainText('No se pudo leer');
  await saveButton(page).click();
  await expect(alert(page)).toContainText('El costo cambió mientras editabas: ahora es $75.00.');
  expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('100');
});
test('Duplicar with a recipe in doubt asks to save first', async ({ page }) => {
  const { meat } = await openWithRecipe(page);
  await once(page, 'POST', RECIPES, storedButLost);
  await qtyOf(page, meat).fill('150');
  await saveButton(page).click();
  await expect(alert(page)).toContainText(LOST);
  await qtyOf(page, meat).fill('100');
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await animationsEnded(page);
  await dishPanel(page).getByRole('button', { name: 'Duplicar' }).click();
  await expect(alert(page)).toHaveText('Guarda tus cambios antes de duplicar.');
});

test('two people change the same recipe: the second one is told and nothing is lost', async ({
  page,
}) => {
  const { dish, name, meat, made } = await openWithRecipe(page);
  const salt = await stock(page, 'Sal de prueba', '0.02');
  await qtyOf(page, meat).fill('150');
  await giveRecipe(page, dish, [
    [made.id, '100'],
    [salt.id, '5'],
  ]);
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await page.getByLabel('Precio con IVA').fill('60');
  await saveButton(page).click();
  await expect(alert(page)).toContainText(CHANGED);
  await animationsEnded(page);
  expect((await api(page, 'GET', `/menu/items/${dish}`)).price).toBe(5000); // nothing went out
  await expect(lines(page)).toHaveCount(2);
  await expect(qtyOf(page, meat)).toHaveValue('150');
  await expect(qtyOf(page, 'Sal de prueba')).toHaveValue('5');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await recipeOf(page, dish))?.lines).toHaveLength(2);
});

/** Someone else saves after the panel read the recipe again and before its own save arrives. */
const beforeTheSave = (page: Page, other: () => Promise<unknown>) =>
  once(page, 'POST', RECIPES, async (route) => {
    await other();
    await route.fallback();
  });

test('a save that arrives after someone else saved is refused: theirs stays, mine stays typed, and saving again writes it', async ({
  page,
}) => {
  const { dish, name, meat, made } = await openWithRecipe(page);
  await qtyOf(page, meat).fill('150');
  await beforeTheSave(page, () => giveRecipe(page, dish, [[made.id, '120']]));
  await saveButton(page).click();
  await expect(alert(page)).toContainText(CHANGED);
  await expect(qtyOf(page, meat)).toHaveValue('150');
  expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('120');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('150');
});

test('the first recipe someone else made while mine was typed is not replaced', async ({
  page,
}) => {
  const name = unique('Sin receta');
  const [dish = ''] = await makeDishes(page, [name], { price: 5000, tax_rate: '0.16' });
  const made = await stock(page, `Chorizo ${name.slice(-5)}`, '0.1');
  await openMenu(page, 'dueño');
  await openDish(page, name);
  await toRecipe(page);
  await search(page).fill(`60 g chorizo ${name.slice(-5)}`);
  await search(page).press('Enter');
  await beforeTheSave(page, () => giveRecipe(page, dish, [[made.id, '90']]));
  await saveButton(page).click();
  await expect(alert(page)).toContainText(CHANGED);
  await expect(qtyOf(page, `Chorizo ${name.slice(-5)}`)).toHaveValue('60');
  expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('90');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await recipeOf(page, dish))?.lines[0]?.qty).toBe('60');
});

test('C6: without permission to see costs there is no Receta, and no cost in any answer', async ({
  page,
}) => {
  const name = unique('Sin permiso');
  const [dish = ''] = await makeDishes(page, [name]);
  const made = await stock(page, 'Carne secreta', '0.1');
  await giveRecipe(page, dish, [[made.id, '100']]);
  await page.route('**/v1/me', async (route) => {
    const answer = await route.fetch();
    const me = (await answer.json()) as Row;
    await route.fulfill({
      response: answer,
      json: { ...me, role: 'cashier', permissions: ['catalog.read', 'catalog.write'] },
    });
  });
  const asked: string[] = [];
  const answers: Promise<string>[] = [];
  page.on('response', (r) => {
    const { pathname } = new URL(r.url());
    if (!pathname.startsWith('/v1/')) return;
    asked.push(pathname);
    answers.push(r.text().catch(() => ''));
  });
  await openMenu(page, 'dueño');
  await openDish(page, name);
  await expect(dishPanel(page).getByRole('tab')).toHaveText(['Datos']);
  await expect(summary(page)).toHaveCount(0);
  await page.getByLabel('Precio con IVA').fill('60');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  await newDish(page);
  await expect(dishPanel(page).getByRole('tab')).toHaveText(['Datos']);
  expect(asked.filter((path) => /ingredients|recipes|costing/.test(path))).toEqual([]);
  for (const text of await Promise.all(answers))
    // the target of a category is a setting, not a cost
    expect(text).not.toMatch(/"(?!target_)\w*(cost|margin)\w*":\s*"?-?\d/);
});

test('C7: changing a recipe makes a new version of it', async ({ page }) => {
  await openMenu(page, 'dueño');
  await openDish(page, 'Torta de pastor');
  await toRecipe(page);
  const [dish] = await dishesNamed(page, 'Torta de pastor');
  const before = await recipeOf(page, dish?.id ?? '');
  await dishPanel(page)
    .getByLabel(/^Cantidad de /)
    .first()
    .fill('123');
  await saveButton(page).click();
  await said(page, '“Torta de pastor” se guardó.');
  const after = await recipeOf(page, dish?.id ?? '');
  expect(after?.recipe_version).toBe(Number(before?.recipe_version) + 1);
  expect(after?.id).not.toBe(before?.id);
});

test('an ingredient that does not exist is made there and joins the recipe', async ({ page }) => {
  const { dish, name } = await openWithRecipe(page);
  await search(page).fill('30 g pápalo de prueba');
  await search(page).press('Enter');
  const making = page.getByRole('dialog', { name: 'Nuevo insumo' });
  await expect(making.getByLabel('Nombre')).toHaveValue('Pápalo de prueba');
  await making.getByLabel(/^Costo/).fill('100');
  await making.getByRole('button', { name: 'Guardar' }).click();
  await expect(making).toHaveCount(0);
  await expect(qtyOf(page, 'Pápalo de prueba')).toHaveValue('30');
  await expect(search(page)).toBeFocused();
  await expect(summary(page)).toContainText('$13.00');
  await saveButton(page).click();
  await said(page, `“${name}” se guardó.`);
  expect((await costOf(page, dish)).cost).toBe(1300);
});

test('what stops the save is shown, in the tab where it is', async ({ page }) => {
  await stock(page, 'Sin precio de prueba', null);
  const { meat } = await openWithRecipe(page);
  await qtyOf(page, meat).fill('');
  await dishPanel(page).getByRole('tab', { name: 'Datos' }).click();
  await saveButton(page).click();
  await animationsEnded(page);
  await expect(qtyOf(page, meat)).toBeFocused();
  await expect(lines(page)).toContainText('Escribe una cantidad mayor que 0.');
  await expect(qtyOf(page, meat)).toHaveAccessibleDescription('Escribe una cantidad mayor que 0.');
  await qtyOf(page, meat).fill('100');
  const portions = dishPanel(page).getByLabel('Porciones que salen');
  await portions.fill('0');
  await saveButton(page).click();
  await expect(portions).toHaveAccessibleDescription('Escribe cuántas porciones salen.');
  await portions.fill('1');
  await search(page).fill('5 g sin precio de prueba');
  await search(page).press('Enter');
  const cost = dishPanel(page).getByLabel('Precio de Sin precio de prueba por kg');
  await cost.fill('0');
  await saveButton(page).click();
  await expect(cost).toHaveAccessibleDescription('Escribe el costo, por ejemplo 32.50.');
  await expect(cost).toBeFocused();
  await dishPanel(page).getByRole('button', { name: 'Quitar Sin precio de prueba' }).click();
  await search(page).fill('algo a medias');
  await saveButton(page).click();
  await expect(dishPanel(page).getByText('Elige un insumo de la lista.')).toBeVisible();
  await search(page).fill('');
  await dishPanel(page)
    .getByRole('button', { name: `Quitar ${meat}` })
    .click();
  await saveButton(page).click();
  await expect(dishPanel(page).getByText('Agrega al menos un ingrediente.')).toBeVisible();
});

test('from Costos it opens on Receta, and the list has the new cost after saving', async ({
  page,
}) => {
  await signInDemo(page, 'dueño');
  await openPlace(page, 'Costos');
  await page.getByRole('searchbox', { name: 'Buscar platillo' }).fill('Torta de pastor');
  const row = page.getByRole('row').filter({ hasText: 'Torta de pastor' });
  await row.getByRole('button').click();
  await expect(dishPanel(page).getByRole('tab', { name: 'Receta' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(summary(page)).toContainText('$34.49');
  await dishPanel(page).getByLabel('Porciones que salen').fill('2');
  await expect(summary(page)).toContainText('$17.24');
  await saveButton(page).click();
  await expect(dishPanel(page)).toHaveCount(0);
  await expect(row).toContainText('$17.24');
  await expect(page.getByRole('searchbox', { name: 'Buscar platillo' })).toHaveValue(
    'Torta de pastor',
  );
});

for (const size of [
  { width: 1180, height: 820 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 320, height: 568 },
])
  test(`Receta fits and is accessible at ${String(size.width)} px`, async ({ page }) => {
    await page.setViewportSize(size);
    await stock(page, 'Ingrediente de nombre larguísimo sin precio de prueba', null);
    await openWithRecipe(page, '12345.678');
    await search(page).fill('ingrediente de nombre larguísimo');
    await search(page).press('Enter');
    await page.keyboard.type('1234567.89');
    await search(page).fill('de prueba');
    await animationsEnded(page);
    const panel = dishPanel(page);
    const edge = await panel.evaluate((el) => el.getBoundingClientRect().right);
    const out = await panel.evaluate(
      (el, right) =>
        [...el.querySelectorAll('*')]
          .filter((x) => !x.closest('[hidden], .sr-only'))
          .filter((x) => x.getBoundingClientRect().right > right + 0.5)
          .map((x) => x.outerHTML.slice(0, 120)),
      edge,
    );
    expect(out).toEqual([]);
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
