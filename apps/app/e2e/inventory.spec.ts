import { AxeBuilder } from '@axe-core/playwright';
import type { Route } from '@playwright/test';
import { expect, type Page, test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Inventario (#184), against the mock API. Every test has a storeroom of its own (`scoped.ts`):
 * "Aguacate Hass" is under its minimum (700 g of 3 kg, $89 a kilo) and "Piña" is below zero.
 */
const DISH = 'Tacos al pastor (orden de 3)';
const list = (page: Page) => page.getByRole('list', { name: 'Insumos', exact: true });
const row = (page: Page, name: string) =>
  list(page).getByRole('button', { name: new RegExp(`^${name}`) });
const recipe = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Recetas', exact: true })
    .getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
const sheet = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

async function openPlace(page: Page): Promise<void> {
  const more = navigation(page).getByRole('button', { name: 'Más' });
  if (await more.isVisible()) {
    await more.click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Inventario/ })
      .click();
  } else await navigation(page).getByRole('button', { name: 'Inventario' }).click();
}
async function openInventory(page: Page, who: 'gerente' | 'dueño' = 'dueño'): Promise<void> {
  await signInDemo(page, who);
  await openPlace(page);
  await expect(row(page, 'Aguacate Hass')).toBeVisible();
}
async function openRecipes(page: Page): Promise<void> {
  await openInventory(page);
  await click(page, 'Recetas');
  await expect(recipe(page, DISH)).toBeVisible();
}

test.describe('Insumos (#184)', () => {
  test('lists what is left, what needs attention first, and finds by name', async ({ page }) => {
    await openInventory(page);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/Queda poco.*700 g.*\$89\.00 por kg/);
    await expect(row(page, 'Piña')).toHaveText(/Para revisar.*−505 g/);
    const names = await list(page).getByRole('button').allInnerTexts();
    const marked = names.map((t) => /Queda poco|Se acabó|Para revisar/.test(t));
    expect(marked.lastIndexOf(true)).toBeLessThan(marked.indexOf(false));
    await expect(row(page, 'Salsa verde')).toHaveCount(0); // a preparation has no stock

    await page.getByRole('searchbox', { name: 'Buscar insumo' }).fill('pina');
    await expect(list(page).getByRole('button')).toHaveCount(1);
    await page.getByRole('searchbox', { name: 'Buscar insumo' }).fill('zzz');
    await expect(page.getByText('No hay resultados para “zzz”')).toBeVisible();
    await click(page, 'Borrar búsqueda');
    await expect(row(page, 'Aguacate Hass')).toBeVisible();
  });

  test('goods in with IVA, then undone', async ({ page }) => {
    await openInventory(page);
    await click(page, 'Llegó mercancía');
    const box = sheet(page, 'Llegó mercancía');
    await box.getByRole('button', { name: 'Guardar llegada' }).click();
    await expect(box.getByText('Elige un insumo de la lista.')).toBeVisible();
    await box.getByRole('searchbox').fill('aguacate');
    await box.getByRole('searchbox').press('Enter');
    await box.getByLabel('¿Cuánto llegó? kg').fill('2');
    await box.getByLabel('¿Cuánto pagaste?').fill('232');
    await expect(box.getByText('Te sale a $116.00 por kg')).toBeVisible();
    await box.getByRole('checkbox', { name: /Incluye 16% de IVA/ }).check();
    await expect(box.getByText('Te sale a $100.00 por kg')).toBeVisible();
    await expect(box.getByText('Antes: $89.00 por kg')).toBeVisible();
    await box.getByLabel('¿Cuánto pagaste?').press('Enter');

    await expect(page.getByText('Llegada guardada: 2 kg de Aguacate Hass')).toBeVisible();
    await expect(box).toHaveCount(0);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/2\.7 kg.*\$100\.00 por kg/);

    // the box is remembered
    await click(page, 'Llegó mercancía');
    await box.getByRole('searchbox').fill('aguacate');
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await expect(box.getByRole('checkbox')).toBeChecked();
    await page.keyboard.press('Escape');

    await click(page, 'Deshacer');
    await expect(page.getByText('Llegada deshecha')).toBeVisible();
    await expect(row(page, 'Aguacate Hass')).toHaveText(/700 g.*\$89\.00 por kg/);
  });

  test('goods in without IVA; a failure keeps what was typed and a double tap saves once', async ({
    page,
  }) => {
    await openInventory(page);
    const keys: (string | undefined)[] = [];
    let fail = true;
    await page.route('**/v1/inventory/receipts', async (route) => {
      keys.push(route.request().headers()['idempotency-key']);
      if (fail) await route.abort();
      else {
        await new Promise((r) => setTimeout(r, 300));
        await route.continue();
      }
    });
    await click(page, 'Llegó mercancía');
    const box = sheet(page, 'Llegó mercancía');
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await expect(box.getByLabel('¿Cuánto llegó? kg')).toBeFocused();
    await box.getByRole('radio', { name: 'g', exact: true }).check();
    await box.getByLabel('¿Cuánto llegó? g').fill('500');
    await box.getByLabel('¿Cuánto pagaste?').fill('40,5');
    await box.getByRole('button', { name: 'Guardar llegada' }).click();
    await expect(box.getByText(/^No se pudo guardar\. Revisa tu conexión/)).toBeVisible();
    await expect(box.getByLabel('¿Cuánto pagaste?')).toHaveValue('40,5');
    fail = false;
    await box.getByRole('button', { name: 'Guardar llegada' }).dblclick();
    await expect(row(page, 'Aguacate Hass')).toHaveText(/1\.2 kg.*\$81\.00 por kg/);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  test('waste of an ingredient warns, saves and is undone', async ({ page }) => {
    await openInventory(page);
    await click(page, 'Merma');
    const box = sheet(page, 'Merma');
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await box.getByLabel('¿Cuánto se perdió? kg').fill('1');
    await expect(box.getByText(/^Es más de lo que hay anotado \(700 g\)/)).toBeVisible();
    await box.getByLabel('¿Cuánto se perdió? kg').fill('0.2');
    await box.getByRole('button', { name: 'Guardar merma' }).click();
    await expect(box.getByText('Elige qué pasó.')).toBeVisible();
    await box.getByRole('radio', { name: 'Caducó', exact: true }).check();
    await box.getByRole('button', { name: 'Guardar merma' }).click();
    await expect(page.getByText('Merma guardada: 200 g de Aguacate Hass')).toBeVisible();
    await expect(row(page, 'Aguacate Hass')).toContainText('500 g');
    await click(page, 'Deshacer');
    await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
  });

  test('waste of a dish takes out its ingredients', async ({ page }) => {
    await openInventory(page);
    const before = await row(page, 'Tortilla de maíz').innerText();
    await click(page, 'Merma');
    const box = sheet(page, 'Merma');
    await box.getByRole('searchbox').fill('tacos al pastor');
    await box.getByRole('button', { name: DISH }).click();
    await box.getByLabel('¿Cuánto se perdió? pza').fill('2');
    await box.getByRole('radio', { name: 'Se cayó', exact: true }).check();
    await box.getByRole('button', { name: 'Guardar merma' }).click();
    await expect(
      page.getByText('Merma guardada: 2 pza de Tacos al pastor (orden de 3)'),
    ).toBeVisible();
    await expect.poll(() => row(page, 'Tortilla de maíz').innerText()).not.toBe(before);
    await click(page, 'Deshacer');
    await expect.poll(() => row(page, 'Tortilla de maíz').innerText()).toBe(before);
  });

  test('only the waste reasons the restaurant kept, and always Otro', async ({ page }) => {
    await page.route('**/v1/settings', async (route) => {
      const answer = await route.fetch();
      const body = (await answer.json()) as { waste_reasons: { code: string }[] };
      body.waste_reasons = body.waste_reasons.filter((r) => r.code !== 'dropped');
      await route.fulfill({ response: answer, json: body });
    });
    await openInventory(page);
    await click(page, 'Merma');
    const box = sheet(page, 'Merma');
    await box.getByRole('searchbox').fill('aguacate');
    await box.getByRole('button', { name: /^Aguacate Hass/ }).click();
    await expect(box.getByRole('radio', { name: 'Caducó', exact: true })).toBeVisible();
    await expect(box.getByRole('radio', { name: 'Otro', exact: true })).toBeVisible();
    await expect(box.getByRole('radio', { name: 'Se cayó', exact: true })).toHaveCount(0);
  });

  test('a minimum over the maximum says so and takes the maximum out', async ({ page }) => {
    await openInventory(page);
    await row(page, 'Aguacate Hass').click();
    const box = sheet(page, 'Aguacate Hass');
    const min = box.getByLabel('Queda poco si hay menos de (kg)');
    await min.fill('500');
    await expect(box.getByText(/^Es más que los .+ que quieres tener\./)).toBeVisible();
    const sent = page.waitForRequest((r) => r.method() === 'PATCH');
    await box.getByRole('button', { name: 'Guardar insumo' }).click();
    const body = (await sent).postDataJSON() as { levels: { max_qty?: string | null }[] };
    expect(body.levels.some((l) => l.max_qty === null)).toBe(true);
    await expect(box).toHaveCount(0);
  });

  test('a count: only what was typed, reviewed against the stock of now, then undone', async ({
    page,
  }) => {
    await openInventory(page);
    await click(page, 'Contar');
    const hay = (name: string) => page.getByLabel(new RegExp(`^¿Cuánto hay de ${name}`));
    await expect(page.getByText('Nada contado todavía')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Revisar conteo' })).toBeDisabled();
    await hay('Aguacate').fill('1.5');
    await hay('Aguacate').press('Enter');
    await expect(hay('Aguacate')).not.toBeFocused();
    await hay('Aceite vegetal').fill('0');

    // leaving asks, and another place of the app does not lose it
    await click(page, 'Cancelar');
    await expect(page.getByText('Se perderán las 2 cantidades que escribiste.')).toBeVisible();
    await click(page, 'Seguir aquí');
    await navigation(page).getByRole('button', { name: 'Costos' }).click();
    await openPlace(page);
    await expect(hay('Aguacate')).toHaveValue('1.5');

    await click(page, 'Revisar conteo');
    const box = sheet(page, 'Revisa tu conteo');
    await expect(box.getByText('Cambia 1 insumo. 1 insumo coincide')).toBeVisible();
    await expect(box.getByRole('list')).toHaveText(
      /Aguacate Hass.*Debía haber 700 g\. Contaste 1\.5 kg.*800 g más/,
    );
    await box.getByRole('button', { name: 'Guardar conteo' }).click();
    await expect(page.getByText('Conteo guardado: 1 cambio')).toBeVisible();
    await expect(row(page, 'Aguacate Hass')).toContainText('1.5 kg');
    await click(page, 'Deshacer');
    await expect(page.getByText('Conteo deshecho')).toBeVisible();
    await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
  });

  test('a count lives through no network and a reload (#207)', async ({ page }) => {
    const cut = (route: Route) => route.abort('internetdisconnected');
    await openInventory(page);
    await click(page, 'Contar');
    const hay = (name: string) => page.getByLabel(new RegExp(`^¿Cuánto hay de ${name}`));
    await hay('Aguacate').fill('1.5');
    await page.route('**/v1/**', cut);
    await hay('Aceite vegetal').fill('3');
    await click(page, 'Revisar conteo');
    await expect(page.getByRole('alert')).toContainText('Revisa tu conexión');
    await page.unroute('**/v1/**', cut);
    await page.reload();
    await signInDemo(page, 'dueño');
    await openPlace(page);
    await expect(hay('Aguacate')).toHaveValue('1.5');
    await expect(hay('Aceite vegetal')).toHaveValue('3');
    await click(page, 'Cancelar');
    await click(page, 'Salir sin guardar');
    await page.reload();
    await openInventory(page);
    await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
  });

  test('a new ingredient, then its minimum; an untouched cost is not sent', async ({ page }) => {
    await openInventory(page);
    await click(page, 'Nuevo insumo');
    const box = sheet(page, 'Nuevo insumo');
    await box.getByLabel('Nombre').fill('aguacate hass');
    await box.getByLabel('Costo por kg, sin IVA').fill('30');
    await box.getByRole('button', { name: 'Guardar insumo' }).click();
    await expect(box.getByText('Ya tienes “Aguacate Hass”. Escribe otro nombre.')).toBeVisible();
    await box.getByLabel('Nombre').fill('Epazote');
    await page.keyboard.press('Escape');
    await expect(box.getByText('¿Salir sin guardar?')).toBeVisible();
    await page.keyboard.press('Escape'); // twice in a row never closes it
    await expect(box.getByLabel('Nombre')).toHaveValue('Epazote');
    await box.getByRole('button', { name: 'Guardar insumo' }).click();
    await expect(row(page, 'Epazote')).toHaveText(/Se acabó.*0 g.*\$30\.00 por kg/);

    await row(page, 'Carne al pastor').click();
    const meat = sheet(page, 'Carne al pastor (adobada)');
    await expect(meat.getByRole('list', { name: 'Últimos movimientos' })).toBeVisible();
    await expect(meat.getByText('Se mide en')).toHaveCount(0);
    await meat.getByLabel('Queda poco si hay menos de (kg)').fill('20');
    const sent = page.waitForRequest((r) => r.method() === 'PATCH');
    await meat.getByRole('button', { name: 'Guardar insumo' }).click();
    const body = (await sent).postDataJSON() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['levels', 'version']);
    await expect(row(page, 'Carne al pastor')).toContainText('Queda poco');
    await expect(row(page, 'Carne al pastor')).toBeFocused();
  });
});

test.describe('Recetas (#184)', () => {
  test('edits a recipe with an ingredient made on the way', async ({ page }) => {
    await openRecipes(page);
    const before = await recipe(page, DISH).innerText();
    await recipe(page, DISH).click();
    const box = sheet(page, DISH);
    const write = box.getByLabel('Agregar ingrediente');
    const lines = box.getByRole('list', { name: 'Ingredientes de la receta' });
    const had = await lines.getByRole('listitem').count();
    await write.fill('20 g achiote');
    await expect(box.getByText('Crear insumo “achiote”')).toBeVisible();
    await box.getByRole('button', { name: 'Crear insumo “achiote”' }).click();
    const create = sheet(page, 'Nuevo insumo');
    await expect(create.getByLabel('Nombre')).toHaveValue('Achiote');
    await create.getByLabel('Costo por kg, sin IVA').fill('100');
    await create.getByRole('button', { name: 'Guardar insumo' }).click();
    await expect(create).toHaveCount(0);
    await expect(lines.getByRole('listitem')).toHaveCount(had + 1);
    await expect(box.getByLabel('Cantidad de Achiote, en g')).toHaveValue('20');
    await expect(lines.getByRole('listitem').last()).toContainText('$2.00');
    await write.fill('achiote');
    await write.press('Enter');
    await expect(box.getByText(/^Achiote ya está en la receta/)).toBeVisible();
    await write.fill('');
    await box.getByRole('button', { name: 'Guardar receta' }).click();
    await expect(page.getByText('Receta guardada: Tacos al pastor (orden de 3)')).toBeVisible();
    await expect.poll(() => recipe(page, DISH).innerText()).not.toBe(before);

    // the same day again: remove it, and the dish costs what it did
    await recipe(page, DISH).click();
    await box.getByRole('button', { name: 'Quitar Achiote' }).click();
    await box.getByRole('button', { name: 'Guardar receta' }).click();
    await expect.poll(() => recipe(page, DISH).innerText()).toBe(before);
  });

  test('a recipe nobody touched is not written again', async ({ page }) => {
    await openRecipes(page);
    let writes = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/v1/recipes')) writes += 1;
    });
    await recipe(page, DISH).click();
    await sheet(page, DISH).getByRole('button', { name: 'Guardar receta' }).click();
    await expect(sheet(page, DISH)).toHaveCount(0);
    expect(writes).toBe(0);
  });

  test('a new preparation; a retry never makes its ingredient twice', async ({ page }) => {
    await openRecipes(page);
    let made = 0;
    let fail = true;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/v1/ingredients')) made += 1;
    });
    await page.route('**/v1/recipes', (route) =>
      route.request().method() === 'POST' && fail ? route.abort() : route.continue(),
    );
    await click(page, 'Nueva preparación');
    const box = sheet(page, 'Nueva preparación');
    await box.getByLabel('Nombre').fill('Salsa macha');
    await box.getByLabel('Agregar ingrediente').fill('1 kg aguacate');
    await box.getByLabel('Agregar ingrediente').press('Enter');
    await expect(box.getByLabel(/^Cantidad de Aguacate/)).toHaveValue('1000');
    await box.getByRole('button', { name: 'Guardar receta' }).click();
    await expect(box.getByText('Escribe cuánto rinde, por ejemplo 2 L.')).toBeVisible();
    await box.getByLabel('¿Cuánto rinde? kg').fill('2');
    await box.getByRole('button', { name: 'Guardar receta' }).click();
    await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    fail = false;
    await box.getByRole('button', { name: 'Guardar receta' }).click();
    await expect(page.getByText('Receta guardada: Salsa macha')).toBeVisible();
    await expect(recipe(page, 'Salsa macha')).toHaveText(/por kg.*Preparación/);
    expect(made).toBe(1);
  });

  test('closing without saving leaves no preparation behind, and its name is free', async ({
    page,
  }) => {
    await openRecipes(page);
    await page.route('**/v1/recipes', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
    const box = sheet(page, 'Nueva preparación');
    const fill = async () => {
      await click(page, 'Nueva preparación');
      await box.getByLabel('Nombre').fill('Salsa tatemada');
      await box.getByLabel('Agregar ingrediente').fill('1 kg aguacate');
      await box.getByLabel('Agregar ingrediente').press('Enter');
      await box.getByLabel('¿Cuánto rinde? kg').fill('2');
      await box.getByRole('button', { name: 'Guardar receta' }).click();
      await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    };
    const leave = async () => {
      const archived = page.waitForResponse((r) => r.request().method() === 'DELETE');
      const again = page.waitForResponse((r) => r.url().includes('/v1/ingredients?'));
      await page.keyboard.press('Escape');
      await box.getByRole('button', { name: 'Salir sin guardar' }).click();
      expect((await archived).status()).toBe(204);
      await again;
    };
    await fill();
    await leave();
    await fill(); // the same name again: not "Ya tienes…"
    await leave();
    await click(page, 'Insumos');
    await expect(row(page, 'Aguacate Hass')).toBeVisible();
    await expect(row(page, 'Salsa tatemada')).toHaveCount(0);
  });

  test('an ingredient made in a recipe that is not saved is there for the next one', async ({
    page,
  }) => {
    await openRecipes(page);
    await recipe(page, DISH).click();
    const box = sheet(page, DISH);
    const write = box.getByLabel('Agregar ingrediente');
    await write.fill('20 g hoja santa');
    await box.getByRole('button', { name: 'Crear insumo “hoja santa”' }).click();
    const create = sheet(page, 'Nuevo insumo');
    await create.getByLabel('Costo por kg, sin IVA').fill('100');
    await create.getByRole('button', { name: 'Guardar insumo' }).click();
    await expect(create).toHaveCount(0);
    const again = page.waitForResponse((r) => r.url().includes('/v1/ingredients?'));
    await page.keyboard.press('Escape');
    await box.getByRole('button', { name: 'Salir sin guardar' }).click();
    await again;
    await recipe(page, DISH).click();
    await write.fill('20 g hoja santa');
    await expect(box.getByRole('button', { name: /^Hoja santa/ })).toBeVisible();
  });
});

test('the kitchen sees no costs, throws away and neither counts nor buys', async ({ page }) => {
  await page.route('**/v1/**', (route) =>
    route.continue({
      headers: { ...route.request().headers(), authorization: 'Bearer mock-kitchen' },
    }),
  );
  await signInDemo(page, 'gerente');
  await openPlace(page);
  const rows = list(page).getByRole('listitem');
  await expect(rows.first()).toBeVisible();
  await expect(list(page)).not.toContainText('$');
  await expect(list(page).getByRole('button')).toHaveCount(0);
  for (const name of ['Llegó mercancía', 'Contar', 'Nuevo insumo', 'Recetas']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await click(page, 'Merma');
  const box = sheet(page, 'Merma');
  await box.getByRole('searchbox').fill('tacos al pastor');
  await box.getByRole('button', { name: DISH }).click();
  await box.getByLabel('¿Cuánto se perdió? pza').fill('1');
  await box.getByRole('radio', { name: 'Otro', exact: true }).check();
  await box.getByRole('button', { name: 'Guardar merma' }).click();
  await expect(
    page.getByText('Merma guardada: 1 pza de Tacos al pastor (orden de 3)'),
  ).toBeVisible();
});

for (const [size, width, height] of [
  ['phone', 390, 844],
  ['desktop', 1280, 856],
] as const) {
  test(`fits a ${size} without scrolling sideways, and passes axe`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openInventory(page);
    const check = async (name: string) => {
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll('html, .panel, .pos-sheet, .pos-sheet-body')].some(
          (e) => e.scrollWidth > e.clientWidth + 1,
        ),
      );
      expect(wide, name).toBe(false);
      const { violations } = await new AxeBuilder({ page }).include('.inventory').analyze();
      expect(
        violations.map((v) => `${v.id}: ${v.nodes[0]?.html ?? ''}`),
        name,
      ).toEqual([]);
      const dir = process.env.TAMAL_SHOTS;
      if (dir !== undefined) await page.screenshot({ path: `${dir}/${size}-${name}.png` });
    };
    await check('1insumos');
    await click(page, 'Llegó mercancía');
    let box = sheet(page, 'Llegó mercancía');
    await check('2llego');
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await box.getByLabel('¿Cuánto llegó? kg').fill('2');
    await box.getByLabel('¿Cuánto pagaste?').fill('232');
    await check('3llego-costo');
    await box.getByRole('button', { name: 'Cerrar' }).click();
    await check('13salir');
    await box.getByRole('button', { name: 'Salir sin guardar' }).click();
    await click(page, 'Merma');
    box = sheet(page, 'Merma');
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await box.getByLabel('¿Cuánto se perdió? kg').fill('2');
    await check('4merma');
    await box.getByRole('button', { name: 'Cerrar' }).click();
    await box.getByRole('button', { name: 'Salir sin guardar' }).click();
    await row(page, 'Piña').click();
    await expect(page.getByRole('list', { name: 'Últimos movimientos' })).toBeVisible();
    await check('8insumo');
    await page.keyboard.press('Escape');
    await click(page, 'Nuevo insumo');
    await check('7nuevo');
    await page.keyboard.press('Escape');
    await click(page, 'Contar');
    await page.getByLabel(/^¿Cuánto hay de Aguacate/).fill('1.5');
    await check('5contar');
    await click(page, 'Revisar conteo');
    await expect(sheet(page, 'Revisa tu conteo')).toBeVisible();
    await check('6revisar');
    await click(page, 'Seguir contando');
    await click(page, 'Cancelar');
    await click(page, 'Salir sin guardar');
    await click(page, 'Recetas');
    await expect(recipe(page, DISH)).toBeVisible();
    await check('9recetas');
    await page.locator('.panel').evaluate((e) => {
      e.scrollTo(0, 500);
    });
    await check('14scroll');
    await recipe(page, DISH).click();
    await check('10receta');
    await page.getByLabel('Agregar ingrediente').fill('20 g ce');
    await check('11receta-lista');
    await page.keyboard.press('Escape');
    await click(page, 'Salir sin guardar');
    await click(page, 'Nueva preparación');
    await check('12preparacion');
  });
}
