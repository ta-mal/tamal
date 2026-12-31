import { AxeBuilder } from '@axe-core/playwright';
import type { Route } from '@playwright/test';
import { expect, type Page, test } from './scoped';
import { animationsEnded, openPlace, signInDemo } from './shell-helpers';

/**
 * Inventario (#184), against the mock API. Every test has a storeroom of its own (`scoped.ts`):
 * "Aguacate Hass" is under its minimum (700 g of 3 kg, $89 a kilo) and "Piña" is below zero.
 */
const LISTS = /\/v1\/(ingredients|inventory\/stock)(\?|$)/;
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

/** What a kilo, a litre or a piece costs is in its panel. */
async function expectCost(page: Page, name: string, cost: string): Promise<void> {
  await row(page, name).click();
  const panel = page.getByRole('dialog', { name: new RegExp(`^${name}`) });
  await expect(panel.locator('.inv-facts')).toContainText(cost);
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await expect(panel).toHaveCount(0);
}
/** The bar of a row as drawn, in percent of it: how full, and where the line is. */
const bar = (page: Page, name: string) =>
  row(page, name).evaluate((r) => {
    const css = (what: string, prop: 'width' | 'left') =>
      parseFloat(r.querySelector<HTMLElement>(what)?.style[prop] ?? 'NaN');
    return [css('.grow-bar-part', 'width'), css('.grow-bar-mark', 'left')];
  });
const filter = (page: Page, name: RegExp) =>
  page.getByRole('group', { name: 'Filtrar insumos' }).getByRole('button', { name });

interface Shelf {
  on_hand?: string;
  min_qty?: string | null;
  max_qty?: string | null;
}
/** The server's answer with other amounts for some ingredients. */
async function shelves(page: Page, by: Record<string, Shelf>): Promise<void> {
  interface Level {
    min_qty?: string | null;
    max_qty?: string | null;
  }
  await page.route(LISTS, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      items: { name: string; on_hand?: string; levels?: Level[] }[];
    };
    for (const i of body.items) {
      const { on_hand, ...level } = by[i.name] ?? {};
      if (i.levels) i.levels = i.levels.map((l) => ({ ...l, ...level }));
      else if (on_hand !== undefined) i.on_hand = on_hand;
    }
    await route.fulfill({ response, json: body });
  });
}

async function openInventory(page: Page, who: 'gerente' | 'dueño' = 'dueño'): Promise<void> {
  await signInDemo(page, who);
  await openPlace(page, 'Inventario');
  await expect(row(page, 'Aguacate Hass')).toBeVisible();
}
/** Agregar, for goods with no order. */
async function openLoose(page: Page) {
  await click(page, 'Agregar');
  await page.getByRole('tab', { name: 'Sin pedido' }).click();
  return sheet(page, 'Agregar');
}
async function openRecipes(page: Page): Promise<void> {
  await openInventory(page);
  await click(page, 'Recetas');
  await expect(recipe(page, DISH)).toBeVisible();
}

test.describe('Insumos (#184)', () => {
  test('lists what is left, what needs attention first, and finds by name', async ({ page }) => {
    await openInventory(page);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/Bajo mínimo.*700 g.*3 kg.*8 kg/);
    await expect(list(page)).not.toContainText('$');
    const names = await list(page).getByRole('button').allInnerTexts();
    const marked = names.map((t) => /Bajo mínimo|Se acabó|Por contar/.test(t));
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
    const box = await openLoose(page);
    await box.getByRole('button', { name: 'Agregar al inventario' }).click();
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
    await expect(row(page, 'Aguacate Hass')).toContainText('2.7 kg');
    await expectCost(page, 'Aguacate Hass', '$100.00 por kg');

    // the box is remembered
    await openLoose(page);
    await box.getByRole('searchbox').fill('aguacate');
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await expect(box.getByRole('checkbox')).toBeChecked();
    await page.keyboard.press('Escape');

    await click(page, 'Deshacer');
    await expect(page.getByText('Llegada deshecha')).toBeVisible();
    await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
    await expectCost(page, 'Aguacate Hass', '$89.00 por kg');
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
    const box = await openLoose(page);
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await expect(box.getByLabel('¿Cuánto llegó? kg')).toBeFocused();
    await box.getByRole('radio', { name: 'g', exact: true }).check();
    await box.getByLabel('¿Cuánto llegó? g').fill('500');
    await box.getByLabel('¿Cuánto pagaste?').fill('40,5');
    await box.getByRole('button', { name: 'Agregar al inventario' }).click();
    await expect(box.getByText(/^No sabemos si se guardó\. Revisa tu conexión/)).toBeVisible();
    await expect(box.getByLabel('¿Cuánto pagaste?')).toHaveValue('40,5');
    fail = false;
    await box.getByRole('button', { name: 'Agregar al inventario' }).dblclick();
    await expect(row(page, 'Aguacate Hass')).toContainText('1.2 kg');
    await expectCost(page, 'Aguacate Hass', '$81.00 por kg');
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
    await openPlace(page, 'Costos');
    await openPlace(page, 'Inventario');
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
    await openPlace(page, 'Inventario');
    await expect(hay('Aguacate')).toHaveValue('1.5');
    await expect(hay('Aceite vegetal')).toHaveValue('3');
    await click(page, 'Cancelar');
    await click(page, 'Salir sin guardar');
    await page.reload();
    await openInventory(page);
    await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
  });

  test('a new ingredient: a name twice is refused, and Escape twice never closes it', async ({
    page,
  }) => {
    await openInventory(page);
    await click(page, 'Nuevo insumo');
    const box = sheet(page, 'Nuevo insumo');
    await box.getByLabel('Nombre').fill('aguacate hass');
    await box.getByLabel('Costo por kg, sin IVA').fill('30');
    await box.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(box.getByText('Ya tienes “Aguacate Hass”. Escribe otro nombre.')).toBeVisible();
    await box.getByLabel('Nombre').fill('Epazote');
    await page.keyboard.press('Escape');
    await expect(box.getByText('¿Salir sin guardar?')).toBeVisible();
    await page.keyboard.press('Escape'); // twice in a row never closes it
    await expect(box.getByLabel('Nombre')).toHaveValue('Epazote');
    await box.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(row(page, 'Epazote')).toHaveText(/Se acabó.*0 g/);
    await expectCost(page, 'Epazote', '$30.00 por kg');
  });
});

test.describe('the level of each insumo and its panel (#2067)', () => {
  const panelOf = (page: Page) => sheet(page, 'Aguacate Hass');
  const save = (page: Page, name = 'Aguacate Hass') =>
    sheet(page, name).getByRole('button', { name: 'Guardar', exact: true }).click();

  test('C1: the bar and its line are the amounts of the insumo', async ({ page }) => {
    await openInventory(page);
    // 700 g and 3 kg of 8 kg
    await expect.poll(() => bar(page, 'Aguacate Hass')).toEqual([8.75, 37.5]);
    // drawn where they say, not only written
    await animationsEnded(page);
    const [full, part] = await row(page, 'Aguacate Hass').evaluate((r) =>
      ['.grow-bar-track', '.grow-bar-part'].map(
        (c) => r.querySelector(c)?.getBoundingClientRect().width ?? 0,
      ),
    );
    expect((part ?? 0) / (full ?? 1)).toBeCloseTo(0.0875, 2);
  });

  test('C2 and C3: with no maximum there is no bar; over it the bar is full and the figure real', async ({
    page,
  }) => {
    await shelves(page, {
      Limón: { max_qty: null },
      Sal: { on_hand: '9000' }, // of 5 kg
      Ajo: { on_hand: '300', max_qty: '300' }, // minimum and maximum are 300 g
      Arroz: { on_hand: '0', min_qty: '0' },
      Azúcar: { min_qty: null },
    });
    await openInventory(page);
    await expect(row(page, 'Limón')).toHaveText(/2\.33 kg.*1 kg.*—/);
    await expect(row(page, 'Limón').locator('.grow-bar')).toHaveCount(0);
    // and its figures stay under their headings
    const columns = (name: string) =>
      row(page, name)
        .locator('.inv-figure')
        .evaluateAll((all) => all.map((f) => Math.round(f.getBoundingClientRect().left)));
    expect(await columns('Limón')).toEqual(await columns('Cilantro'));
    await expect(row(page, 'Sal')).toHaveText(/9 kg.*1 kg.*5 kg/);
    await row(page, 'Sal').scrollIntoViewIfNeeded();
    await expect.poll(() => bar(page, 'Sal')).toEqual([100, 20]);
    // a full shelf is not about to run out
    await row(page, 'Ajo').scrollIntoViewIfNeeded();
    await expect.poll(() => bar(page, 'Ajo')).toEqual([100, 100]);
    await expect(row(page, 'Ajo').locator('.inv-badge')).toHaveCount(0);
    // a minimum of zero is written and draws no line; nor does none
    await expect(row(page, 'Arroz')).toHaveText(/Se acabó.*0 g.*0 g.*10 kg/);
    await expect(row(page, 'Arroz').locator('.grow-bar-mark')).toHaveCount(0);
    await expect(row(page, 'Azúcar')).toHaveText(/4\.5 kg.*—.*10 kg/);
    await expect(row(page, 'Azúcar').locator('.grow-bar-mark')).toHaveCount(0);
  });

  test('C4: below zero says Por contar, and no figure below zero is written', async ({ page }) => {
    const minus = async (where: string) => {
      expect(await page.locator('.inventory').first().innerText(), where).not.toMatch(/[−-]\s?505/);
    };
    await openInventory(page);
    await expect(row(page, 'Piña')).toHaveText(/Por contar.*—.*1\.5 kg.*5 kg/);
    await filter(page, /^Por contar/).click();
    await expect(filter(page, /^Por contar/)).toHaveText('Por contar (1)');
    await expect(list(page).getByRole('button')).toHaveCount(1);
    await expect(row(page, 'Piña')).toBeVisible();
    await minus('list');
    await row(page, 'Piña').click();
    const box = sheet(page, 'Piña');
    await expect(box.locator('.inv-facts')).toHaveText(/Existencia—\s*Por contar/);
    await expect(box.getByRole('list', { name: 'Últimos movimientos' })).toBeVisible();
    await minus('panel');
    await box.getByRole('button', { name: 'Cerrar' }).click();

    for (const action of ['Agregar', 'Merma']) {
      if (action === 'Agregar') await openLoose(page);
      else await click(page, action);
      await sheet(page, action).getByRole('searchbox').fill('piña');
      await expect(sheet(page, action).getByRole('button', { name: /^Piña/ })).toHaveText('Piña—');
      await sheet(page, action).getByRole('button', { name: 'Cerrar' }).click();
    }
    await click(page, 'Contar');
    await page.getByLabel(/^¿Cuánto hay de Piña/).fill('2');
    await click(page, 'Revisar conteo');
    await expect(sheet(page, 'Revisa tu conteo').getByRole('list')).toContainText(
      'Debía haber —. Contaste 2 kg',
    );
    await expect(sheet(page, 'Revisa tu conteo').getByRole('list')).not.toContainText('más');
    await click(page, 'Guardar conteo');
    await filter(page, /^Todo/).click();
    await expect(row(page, 'Piña')).toContainText('2 kg');
    await expect(filter(page, /^Por contar/)).toHaveText('Por contar (0)');
    await click(page, 'Conteos');
    await expect(page.getByText(/Debía haber —\. Contaste 2\skg\./)).toBeVisible();
  });

  test('the filters count, narrow the list and work with the search', async ({ page }) => {
    await openInventory(page);
    await expect(filter(page, /^Todo/)).toHaveAttribute('aria-pressed', 'true');
    await filter(page, /^Por terminarse/).click();
    await expect(filter(page, /^Por terminarse/)).toHaveText('Por terminarse (2)');
    await expect(list(page).getByRole('button')).toHaveText([/^Bistec de res/, /^Chile serrano/]);
    await page.getByRole('searchbox', { name: 'Buscar insumo' }).fill('chile');
    await expect(list(page).getByRole('button')).toHaveText([/^Chile serrano/]);
    await click(page, 'Borrar búsqueda');
    await filter(page, /^Bajo mínimo/).click();
    await expect(list(page).getByRole('button')).toHaveText([/^Aguacate Hass/]);
  });

  test('C5: a count from the panel is what there is, leaves its movement and is undone', async ({
    page,
  }) => {
    await openInventory(page);
    await row(page, 'Aguacate Hass').click();
    await panelOf(page).getByLabel('Cantidad contada (kg)').fill('4.5');
    const sent = page.waitForRequest((r) => r.url().endsWith('/v1/inventory/quick-counts'));
    await save(page);
    const body = (await sent).postDataJSON() as { lines: { entries: unknown }[] };
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]?.entries).toEqual([{ qty: '4.5', unit: 'kg' }]);
    await expect(page.getByText('Conteo guardado: 4.5 kg de Aguacate Hass')).toBeVisible();
    await expect(panelOf(page)).toHaveCount(0);
    await expect(row(page, 'Aguacate Hass')).toContainText('4.5 kg');
    await expect(row(page, 'Aguacate Hass')).toBeFocused();
    await expect.poll(() => bar(page, 'Aguacate Hass')).toEqual([56.25, 37.5]);

    await row(page, 'Aguacate Hass').click();
    await expect(
      panelOf(page)
        .getByRole('list', { name: 'Últimos movimientos' })
        .getByRole('listitem')
        .first(),
    ).toHaveText(/Conteo.*\+3\.8 kg/);
    await panelOf(page).getByRole('button', { name: 'Cerrar' }).click();
    await click(page, 'Deshacer');
    await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
  });

  test('C5: what moves with the panel open does not change what was counted', async ({ page }) => {
    await openInventory(page);
    await row(page, 'Aguacate Hass').click();
    await panelOf(page).getByLabel('Cantidad contada (kg)').fill('4');
    // 200 g leave from another device meanwhile
    const gone = await page.evaluate(async () => {
      const headers = { authorization: 'Bearer mock-owner', 'content-type': 'application/json' };
      const read = async <T>(url: string) => (await (await fetch(url, { headers })).json()) as T;
      const me = await read<{ locations: { id: string }[] }>('/v1/me');
      const location_id = me.locations[0]?.id ?? '';
      const stock = await read<{ items: { ingredient_id: string; name: string }[] }>(
        `/v1/inventory/stock?location_id=${location_id}`,
      );
      const subject_id = stock.items.find((i) => i.name === 'Aguacate Hass')?.ingredient_id;
      const waste = {
        location_id,
        subject_kind: 'ingredient',
        subject_id,
        qty: '200',
        unit: 'g',
        reason_code: 'other',
      };
      const body = JSON.stringify(waste);
      return (await fetch('/v1/inventory/waste', { method: 'POST', headers, body })).status;
    });
    expect(gone).toBe(201);
    await save(page);
    await expect(row(page, 'Aguacate Hass')).toContainText('4 kg');
    await row(page, 'Aguacate Hass').click();
    // from the 500 g there were at that moment, not the 700 of when it was opened
    await expect(
      panelOf(page)
        .getByRole('list', { name: 'Últimos movimientos' })
        .getByRole('listitem')
        .first(),
    ).toHaveText(/Conteo.*\+3\.5 kg/);
  });

  test('C5: a lost answer, sent again, is one count; another figure is another count', async ({
    page,
  }) => {
    await openInventory(page);
    const keys: (string | undefined)[] = [];
    let lose = true;
    await page.route('**/v1/inventory/quick-counts', async (route) => {
      keys.push(route.request().headers()['idempotency-key']);
      if (!lose) return route.continue();
      await route.fetch(); // it arrived; its answer did not
      return route.abort();
    });
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    await box.getByLabel('Cantidad contada (kg)').fill('2');
    await save(page);
    await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    await expect(box.getByLabel('Cantidad contada (kg)')).toHaveValue('2');
    await save(page);
    await expect.poll(() => keys.length).toBe(2);
    await expect(box.getByRole('button', { name: 'Guardar', exact: true })).toBeEnabled();
    expect(keys[1]).toBe(keys[0]);
    lose = false;
    await box.getByLabel('Cantidad contada (kg)').fill('2.5');
    await save(page);
    await expect(row(page, 'Aguacate Hass')).toContainText('2.5 kg');
    expect(keys[2]).not.toBe(keys[0]);
    await row(page, 'Aguacate Hass').click();
    const moves = box.getByRole('list', { name: 'Últimos movimientos' }).getByRole('listitem');
    await expect(moves.nth(0)).toHaveText(/Conteo.*\+500 g/);
    await expect(moves.nth(1)).toHaveText(/Conteo.*\+1\.3 kg/); // once
  });

  test('saving leaves the page where it was', async ({ page }) => {
    await openInventory(page);
    const last = row(page, 'Tomate verde');
    await last.scrollIntoViewIfNeeded();
    await animationsEnded(page);
    await last.click();
    const box = sheet(page, 'Tomate verde');
    await animationsEnded(page);
    const at = async () => (await last.boundingBox())?.y ?? NaN;
    const before = await at();
    await box.getByLabel('Máximo (kg)').fill('9');
    await save(page, 'Tomate verde');
    await expect(last).toHaveText(/2 kg.*9 kg/);
    await expect(box).toHaveCount(0);
    await animationsEnded(page);
    expect(Math.abs((await at()) - before)).toBeLessThan(2);
  });

  test('C7: an account that cannot write reads the panel, with nothing to type or save', async ({
    page,
  }) => {
    await page.route('**/v1/me', async (route) => {
      const response = await route.fetch();
      const me = (await response.json()) as object;
      await route.fulfill({ response, json: { ...me, role: 'support' } });
    });
    await openInventory(page);
    await expect(page.getByRole('button', { name: 'Contar', exact: true })).toHaveCount(0);
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    await expect(box.locator('.inv-facts')).toHaveText(/700 g.*Mínimo3 kg.*Máximo8 kg/);
    await expect(box.locator('input')).toHaveCount(0);
    await expect(box.getByRole('button')).toHaveText(['Cerrar']);
  });

  test('a count that was saved is not sent again when its levels fail', async ({ page }) => {
    await openInventory(page);
    let counts = 0;
    let fail = true;
    page.on('request', (r) => {
      if (r.url().endsWith('/v1/inventory/quick-counts')) counts += 1;
    });
    await page.route('**/v1/ingredients/*', (route) =>
      route.request().method() === 'PATCH' && fail ? route.abort() : route.continue(),
    );
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    await box.getByLabel('Cantidad contada (kg)').fill('2');
    await box.getByLabel('Máximo (kg)').fill('10');
    await save(page);
    await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    await expect(box.getByLabel('Cantidad contada (kg)')).toHaveValue('');
    await expect(box.locator('.inv-facts')).toContainText('2 kg');
    fail = false;
    await save(page);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/2 kg.*3 kg.*10 kg/);
    expect(counts).toBe(1);
  });

  test('levels whose answer was lost can be put back, and a lone point erases nothing', async ({
    page,
  }) => {
    await openInventory(page);
    let lose = true;
    await page.route('**/v1/ingredients/*', async (route) => {
      if (route.request().method() !== 'PATCH' || !lose) return route.continue();
      lose = false;
      await route.fetch(); // it was saved; its answer did not arrive
      return route.abort();
    });
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    const max = box.getByLabel('Máximo (kg)');
    await max.fill('10');
    await save(page);
    await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    await expect(row(page, 'Aguacate Hass')).toContainText('10 kg');
    await max.fill('.');
    await save(page);
    await expect(box.getByText('Escribe la cantidad con números.')).toBeVisible();
    await max.fill('8');
    await save(page);
    await expect(box).toHaveCount(0);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/3 kg.*8 kg/);
  });

  test('a save with no answer, then put back with no network, is not taken as nothing to save', async ({
    page,
  }) => {
    await openInventory(page);
    let down = false;
    await page.route(LISTS, (route) => (down ? route.abort() : route.fallback()));
    // each arrives, its answer does not, and the network goes with it
    await page.route(/\/v1\/(ingredients\/[^/?]+|inventory\/quick-counts)$/, async (route) => {
      if (route.request().method() === 'GET' || down) return route.fallback();
      down = true;
      await route.fetch();
      return route.abort();
    });
    const box = panelOf(page);
    const unsure = box.getByText('No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.');

    await row(page, 'Aguacate Hass').click();
    await box.getByLabel('Máximo (kg)').fill('10');
    await save(page);
    await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    await box.getByLabel('Máximo (kg)').fill('8');
    await save(page);
    await expect(unsure).toBeVisible();
    down = false;
    await save(page); // reads what there is: 10, so the 8 is a change
    await expect(row(page, 'Aguacate Hass')).toContainText('10 kg');
    await expect(unsure).toHaveCount(0);
    await page.unroute(/\/v1\/(ingredients\/[^/?]+|inventory\/quick-counts)$/);
    await save(page);
    await expect(box).toHaveCount(0);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/3 kg.*8 kg/);
  });

  test('a slow list that lands during a save with no answer does not settle it', async ({
    page,
  }) => {
    await openInventory(page);
    let lists: 'up' | 'slow' | 'down' = 'up';
    let land: () => void = () => undefined;
    const landing = new Promise<void>((resolve) => (land = resolve));
    await page.route(LISTS, async (route) => {
      if (lists === 'down') return route.abort();
      if (lists === 'slow') {
        const response = await route.fetch(); // read before the save below
        await landing;
        return route.fulfill({ response });
      }
      return route.fallback();
    });
    let saves = 0;
    await page.route('**/v1/ingredients/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      saves += 1;
      if (saves === 1) {
        lists = 'slow';
        return route.abort(); // it never arrived; its reload is the slow one
      }
      const read = page.waitForResponse((r) => r.url().includes('/v1/inventory/stock'));
      await route.fetch();
      land();
      await read;
      await page.waitForTimeout(200); // the list is on the page
      lists = 'down';
      return route.abort();
    });
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    const button = box.getByRole('button', { name: 'Guardar', exact: true });
    await box.getByLabel('Máximo (kg)').fill('10');
    await save(page);
    await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    await save(page);
    await expect.poll(() => saves).toBe(2);
    await expect(button).toBeEnabled();
    await box.getByLabel('Máximo (kg)').fill('8'); // what the old list says
    await save(page);
    await expect(box.getByText(/^No sabemos si se guardó/)).toBeVisible();
    await expect(box).toBeVisible();
  });

  test('a count with no answer, then erased: the list has it once the panel closes', async ({
    page,
  }) => {
    await openInventory(page);
    let down = false;
    await page.route(LISTS, (route) => (down ? route.abort() : route.fallback()));
    await page.route('**/v1/inventory/quick-counts', async (route) => {
      down = true;
      await route.fetch();
      return route.abort();
    });
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    await box.getByLabel('Cantidad contada (kg)').fill('2');
    await save(page);
    await expect(box.getByText(/^No se pudo guardar/)).toBeVisible();
    await box.getByLabel('Cantidad contada (kg)').fill('');
    await save(page);
    await expect(box.getByText(/^No sabemos si se guardó/)).toBeVisible();
    down = false;
    await box.getByRole('button', { name: 'Cerrar' }).click();
    await expect(box).toHaveCount(0);
    await expect(row(page, 'Aguacate Hass')).toContainText('2 kg');
  });

  test('a count corrected at once leaves one Deshacer, of the last', async ({ page }) => {
    await openInventory(page);
    for (const qty of ['4.5', '5']) {
      await row(page, 'Aguacate Hass').click();
      await panelOf(page).getByLabel('Cantidad contada (kg)').fill(qty);
      await save(page);
      await expect(page.getByText(`Conteo guardado: ${qty} kg de Aguacate Hass`)).toBeVisible();
      await expect(panelOf(page)).toHaveCount(0);
    }
    await expect(page.getByRole('button', { name: 'Deshacer', exact: true })).toHaveCount(1);
    await click(page, 'Deshacer');
    await expect(row(page, 'Aguacate Hass')).toContainText('4.5 kg');
  });

  const countOne = async (page: Page, qty: string) => {
    await row(page, 'Aguacate Hass').click();
    await panelOf(page).getByLabel('Cantidad contada (kg)').fill(qty);
    await save(page);
    await expect(panelOf(page)).toHaveCount(0);
    await expect(row(page, 'Aguacate Hass')).toContainText(`${qty} kg`);
  };
  const UNKNOWN = /^No sabemos si se deshizo/;

  test('a Deshacer in doubt gives way to a newer count', async ({ page }) => {
    await openInventory(page);
    await countOne(page, '5');
    await page.route('**/v1/inventory/counts/*', (route) => route.abort(), { times: 1 });
    await click(page, 'Deshacer');
    await expect(page.getByText(UNKNOWN)).toBeVisible();
    await countOne(page, '9');
    // before it would leave by itself
    await expect(page.getByText(UNKNOWN)).toHaveCount(0, { timeout: 1500 });
    await expect(page.getByRole('button', { name: 'Deshacer', exact: true })).toHaveCount(1);
  });

  test('a Deshacer that fails after a newer count offers no other try', async ({ page }) => {
    await openInventory(page);
    await countOne(page, '5');
    let fail: () => void = () => undefined;
    const held = new Promise<void>((done) => (fail = done));
    await page.route(
      '**/v1/inventory/counts/*',
      async (route) => {
        await held;
        await route.abort();
      },
      { times: 1 },
    );
    await click(page, 'Deshacer');
    await countOne(page, '9');
    fail();
    await expect(page.getByText(UNKNOWN)).toBeVisible();
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: UNKNOWN }).getByRole('button'),
    ).toHaveCount(0);
  });

  test('a count of one takes away the Deshacer of a whole count that had it', async ({ page }) => {
    await openInventory(page);
    await click(page, 'Contar');
    await page.getByLabel(/^¿Cuánto hay de Aguacate/).fill('5');
    await click(page, 'Revisar conteo');
    await click(page, 'Guardar conteo');
    await expect(row(page, 'Aguacate Hass')).toContainText('5 kg');
    await countOne(page, '9');
    // before it would leave by itself
    await expect(page.getByRole('button', { name: 'Deshacer', exact: true })).toHaveCount(1, {
      timeout: 1500,
    });
    await click(page, 'Deshacer');
    await expect(row(page, 'Aguacate Hass')).toContainText('5 kg');
  });

  test('a count undone with its answer lost says so the second time', async ({ page }) => {
    await openInventory(page);
    await countOne(page, '5');
    await page.route(
      '**/v1/inventory/counts/*',
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await click(page, 'Deshacer');
    const unknown = page.locator('[data-sonner-toast]').filter({ hasText: UNKNOWN });
    await unknown.getByRole('button', { name: 'Deshacer' }).click();
    await expect(page.getByText('Ya se había deshecho.')).toBeVisible();
    await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
  });

  test('two insumos with the same name can still be counted', async ({ page }) => {
    await page.route(/\/v1\/ingredients(\?|$)/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: { name: string }[] };
      const twin = body.items.find((i) => i.name === 'Limón');
      if (twin) twin.name = 'Aguacate hass';
      await route.fulfill({ response, json: body });
    });
    await openInventory(page);
    await list(page).getByText('Aguacate Hass', { exact: true }).click();
    await panelOf(page).getByLabel('Cantidad contada (kg)').fill('2');
    await save(page);
    await expect(page.getByText('Conteo guardado: 2 kg de Aguacate Hass')).toBeVisible();
  });

  test('C6: a minimum over the maximum is an error in its field; equal is fine', async ({
    page,
  }) => {
    await openInventory(page);
    const sent: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH') sent.push(r.postDataJSON() as Record<string, unknown>);
    });
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    const min = box.getByLabel('Mínimo (kg)');
    await min.fill('9');
    await save(page);
    await expect(box.getByText('El mínimo no puede ser mayor que el máximo.')).toBeVisible();
    await expect(min).toHaveAttribute('aria-invalid', 'true');
    await expect(min).toBeFocused();
    expect(sent).toEqual([]);
    await min.fill('8');
    await save(page);
    await expect(box).toHaveCount(0);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/700 g.*8 kg.*8 kg/);
    expect(Object.keys(sent[0] ?? {}).sort()).toEqual(['levels', 'version']);

    await row(page, 'Aguacate Hass').click();
    await min.fill('');
    await box.getByLabel('Máximo (kg)').fill('');
    await save(page);
    await expect(row(page, 'Aguacate Hass')).toHaveText(/700 g.*—.*—/);
    await expect(row(page, 'Aguacate Hass').locator('.grow-bar')).toHaveCount(0);
  });

  test('closing with something typed asks; its name, cost and prices are in the panel', async ({
    page,
  }) => {
    await openInventory(page);
    await row(page, 'Aguacate Hass').click();
    const box = panelOf(page);
    await box.getByText('Historial de precio').click();
    await expect(
      box.getByRole('list', { name: 'Historial de precio' }).getByRole('listitem').first(),
    ).toContainText('por kg');
    await box.getByText('Nombre y costo').click();
    await box.getByLabel('Nombre', { exact: true }).fill('');
    await box.getByText('Nombre y costo').click(); // folded: the error opens it
    await save(page);
    await expect(box.getByText('Escribe el nombre.')).toBeVisible();
    await expect(box.getByLabel('Nombre', { exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(box.getByText('¿Salir sin guardar?')).toBeVisible();
    await box.getByRole('button', { name: 'Seguir aquí' }).click();
    await box.getByLabel('Nombre', { exact: true }).fill('Aguacate');
    await box.getByLabel('Costo por kg, sin IVA').fill('95');
    await save(page);
    await expect(row(page, 'Aguacate')).toContainText('700 g');
    await expectCost(page, 'Aguacate', '$95.00 por kg');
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

  /** The recipe of `DISH` on the server, and a save of it as another person would. */
  const OWNER = { Authorization: 'Bearer mock-owner' };
  interface Stored {
    target_id: string;
    target_name: string;
    yield_qty: string;
    lines: { ingredient_id: string; qty: string; unit: string; yield_override_pct?: string }[];
  }
  const stored = async (page: Page) => {
    const answer = await page.request.get('/v1/recipes?limit=200', { headers: OWNER });
    const { items } = (await answer.json()) as { items: Stored[] };
    const found = items.find((r) => r.target_name === DISH);
    if (found === undefined) throw new Error('no recipe');
    return found;
  };
  const firstQty = async (page: Page) => Number((await stored(page)).lines[0]?.qty);
  async function otherSaves(page: Page, qty: string, pct?: string) {
    const { target_id, yield_qty, lines } = await stored(page);
    const answer = await page.request.post('/v1/recipes', {
      headers: OWNER,
      data: {
        target_kind: 'menu_item',
        target_id,
        yield_qty,
        lines: lines.map(({ ingredient_id, unit, qty: was }, n) => ({
          ingredient_id,
          unit,
          qty: n === 0 ? qty : was,
          yield_override_pct: n === 0 ? pct : undefined,
        })),
      },
    });
    expect(answer.ok()).toBe(true);
  }
  async function openDishSheet(page: Page) {
    await openRecipes(page);
    await recipe(page, DISH).click();
    const box = sheet(page, DISH);
    return {
      box,
      qty: box.getByLabel(/^Cantidad de /).first(),
      save: box.getByRole('button', { name: 'Guardar receta' }),
    };
  }
  /** The next save goes in and its answer does not come back. */
  async function loseNextSave(page: Page) {
    let lost = false;
    await page.route('**/v1/recipes', async (route) => {
      if (lost || route.request().method() !== 'POST') return route.fallback();
      lost = true;
      await route.fetch();
      return route.abort();
    });
  }

  test('a recipe someone else changed is not written over: what was typed stays, and saving again writes it', async ({
    page,
  }) => {
    const { box, qty, save } = await openDishSheet(page);
    await qty.fill('150');
    await otherSaves(page, '120');
    await save.click();
    await expect(box.getByRole('alert')).toContainText('Esta receta cambió desde que la viste');
    await expect(qty).toHaveValue('150');
    expect(await firstQty(page)).toBe(120);
    await save.click();
    await expect(page.getByText(`Receta guardada: ${DISH}`)).toBeVisible();
    expect(await firstQty(page)).toBe(150);
  });

  /** Changes the next request of this kind, then lets the rest through. */
  async function onRecipes(page: Page, method: string, times: readonly number[], lose: boolean) {
    let n = 0;
    await page.route(
      (url) => url.pathname.endsWith('/v1/recipes'),
      async (route) => {
        if (route.request().method() !== method || !times.includes(++n)) return route.fallback();
        if (lose) await route.fetch(); // stored, and its answer does not come back
        return route.abort();
      },
    );
  }
  const CHANGED = 'Esta receta cambió desde que la viste';

  test('after a conflict, putting the opened amount back and saving writes it', async ({
    page,
  }) => {
    const { box, qty, save } = await openDishSheet(page);
    const was = await qty.inputValue();
    await qty.fill('150');
    await otherSaves(page, '120');
    await save.click();
    await expect(box.getByRole('alert')).toContainText(CHANGED);
    await qty.fill(was);
    await save.click();
    await expect(page.getByText(`Receta guardada: ${DISH}`)).toBeVisible();
    expect(await firstQty(page)).toBe(Number(was));
  });

  test('a recipe that differs from a lost save only in the yield of a line is not taken as its own', async ({
    page,
  }) => {
    const { box, qty, save } = await openDishSheet(page);
    await onRecipes(page, 'POST', [1], false); // never arrives
    await qty.fill('150');
    await save.click();
    await expect(box.getByRole('alert')).toBeVisible();
    await otherSaves(page, '150', '50');
    await save.click();
    await expect(box.getByRole('alert')).toContainText(CHANGED);
    expect((await stored(page)).lines[0]?.yield_override_pct).toBe('50');
  });

  test('a save over its own lost one whose answer is lost too blames nobody', async ({ page }) => {
    const { box, qty, save } = await openDishSheet(page);
    await onRecipes(page, 'POST', [1, 3], true); // the second POST is the 409, the third goes over it
    await qty.fill('150');
    await save.click();
    await expect(box.getByRole('alert')).toBeVisible();
    await qty.fill('160');
    await save.click();
    await expect.poll(() => firstQty(page)).toBe(160);
    await expect(save).toBeEnabled();
    await qty.fill('170');
    await save.click();
    await expect(page.getByText(`Receta guardada: ${DISH}`)).toBeVisible();
    expect(await firstQty(page)).toBe(170);
  });

  test('a conflict is still told when the recipe cannot be read after it', async ({ page }) => {
    const { box, qty, save } = await openDishSheet(page);
    const was = await qty.inputValue();
    await qty.fill('150');
    await otherSaves(page, '120');
    await onRecipes(page, 'GET', [1], false);
    await save.click();
    await expect(box.getByRole('alert')).toContainText(CHANGED);
    // the opened amount put back is still something to save
    await qty.fill(was);
    await save.click();
    await expect(box.getByRole('alert')).toContainText(CHANGED);
    expect(await firstQty(page)).toBe(120);
    await save.click();
    await expect(page.getByText(`Receta guardada: ${DISH}`)).toBeVisible();
    expect(await firstQty(page)).toBe(Number(was));
  });

  for (const [how, second] of [
    ['corrected', '160'],
    ['put back', null],
  ] as const) {
    test(`a save whose answer is lost, then ${how}: it is saved and nobody is blamed`, async ({
      page,
    }) => {
      const { box, qty, save } = await openDishSheet(page);
      const was = await qty.inputValue();
      await loseNextSave(page);
      await qty.fill('150');
      await save.click();
      await expect(box.getByRole('alert')).toBeVisible();
      await qty.fill(second ?? was);
      await save.click();
      await expect(page.getByText(`Receta guardada: ${DISH}`)).toBeVisible();
      expect(await firstQty(page)).toBe(Number(second ?? was));
    });
  }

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
  await openPlace(page, 'Inventario');
  const rows = list(page).getByRole('listitem');
  await expect(rows.first()).toBeVisible();
  await expect(list(page)).not.toContainText('$');
  await expect(list(page).getByRole('button')).toHaveCount(0);
  for (const name of ['Pedir', 'Agregar', 'Compras', 'Contar', 'Nuevo insumo', 'Recetas']) {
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
      await animationsEnded(page);
      const wide = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            'html, .panel, .pos-sheet, .pos-sheet-body, .slide-panel-body',
          ),
        ].some((e) => e.scrollWidth > e.clientWidth + 1),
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
    let box = await openLoose(page);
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
