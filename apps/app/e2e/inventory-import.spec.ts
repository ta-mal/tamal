import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/** Importar insumos (#186), against the mock API, which really reads the .xlsx. */
type Cells = readonly (string | number | null)[];
const DISH = 'Tacos al pastor (orden de 3)';

/** The template as a person fills it: below its three examples (the first is row 9). */
function sheetFile(ingredients: readonly Cells[], recipes: readonly Cells[] = []): Buffer {
  const code = `
import io, json, sys
from openpyxl import load_workbook
from tamal_mock_api.ingredient_import import template
book = load_workbook(io.BytesIO(template([])))
for title, rows in json.load(sys.stdin).items():
    for n, row in enumerate(rows, 9):
        for c, value in enumerate(row, 1):
            book[title].cell(n, c, value)
book.save(sys.stdout.buffer)`;
  return execFileSync('uv', ['run', '--frozen', 'python', '-c', code], {
    input: JSON.stringify({ Insumos: ingredients, Recetas: recipes }),
    cwd: new URL('../../..', import.meta.url),
  });
}

const THREE_ERRORS: Cells[] = [
  ['Achiote', 'kg', 95, 1],
  ['Comino', 'kg', 180, null],
  ['Epazote', 'manojo', 8, null],
  ['Jitomate', 'kg', 31, 2],
  ['Queso panela', 'kg', null, 1],
  ['Comino', 'kg', 180, null],
];

const list = (page: Page) => page.getByRole('list', { name: 'Insumos', exact: true });
const row = (page: Page, name: string) =>
  list(page).getByRole('button', { name: new RegExp(`^${name}`) });
const box = (page: Page) => page.getByRole('dialog', { name: 'Importar insumos', exact: true });
const card = (page: Page, where: string) =>
  box(page)
    .getByRole('list', { name: 'Filas por corregir' })
    .getByRole('listitem')
    .filter({ has: page.getByText(where, { exact: true }) });
const guardar = (page: Page) => box(page).getByRole('button', { name: /^Guardar/ });

/** What a kilo costs is in the panel of its row. */
async function expectCost(page: Page, name: string, cost: string): Promise<void> {
  await row(page, name).click();
  const panel = page.getByRole('dialog', { name: new RegExp(`^${name}`) });
  await expect(panel.locator('.inv-facts')).toContainText(cost);
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await expect(panel).toHaveCount(0);
}
async function openImport(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  const more = navigation(page).getByRole('button', { name: 'Más' });
  if (await more.isVisible()) {
    await more.click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Inventario/ })
      .click();
  } else await navigation(page).getByRole('button', { name: 'Inventario' }).click();
  await expect(row(page, 'Jitomate')).toBeVisible();
  const dir = process.env.TAMAL_SHOTS;
  if (dir !== undefined) {
    await page.screenshot({ path: `${dir}/0-${String(page.viewportSize()?.width)}.png` });
  }
  await page.getByRole('button', { name: 'Importar', exact: true }).click();
  await expect(box(page)).toBeVisible();
}
const upload = (page: Page, buffer: Buffer, name = 'Mis insumos.xlsx') =>
  page
    .getByTestId('import-file')
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer });

/** No sideways scroll, 44 px targets, axe; and a picture when `TAMAL_SHOTS` says where. */
async function look(page: Page, name: string): Promise<void> {
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll('html, .panel, .pos-sheet, .pos-sheet-body')].some(
      (e) => e.scrollWidth > e.clientWidth + 1,
    ),
  );
  expect(wide, name).toBe(false);
  const small = await box(page).evaluate((e) =>
    [...e.querySelectorAll('button, input:not([hidden])')]
      .filter((b) => b.getBoundingClientRect().height < 44)
      .map((b) => b.outerHTML),
  );
  expect(small, name).toEqual([]);
  const { violations } = await new AxeBuilder({ page }).include('.inventory').analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html ?? ''}`),
    name,
  ).toEqual([]);
  const dir = process.env.TAMAL_SHOTS;
  if (dir !== undefined) await page.screenshot({ path: `${dir}/${name}.png` });
}

for (const [size, width, height] of [
  ['phone', 390, 844],
  ['laptop', 1280, 856],
] as const) {
  test(`${size}: a file with 3 errors is corrected here, saved and undone`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openImport(page);
    await look(page, `${size}-1inicio`);

    const downloaded = page.waitForEvent('download');
    await box(page).getByRole('button', { name: 'Descargar plantilla' }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe('plantilla-insumos.xlsx');
    expect(
      readFileSync(await file.path())
        .subarray(0, 2)
        .toString(),
    ).toBe('PK');

    await upload(page, sheetFile(THREE_ERRORS));
    await expect(box(page).getByText('Falta corregir 3 filas')).toBeVisible();
    await expect(
      box(page).getByText('3 filas están listas. Todavía no se guarda nada.'),
    ).toBeVisible();
    await expect(card(page, 'Fila 9')).toHaveCount(0); // nothing to decide in it
    await look(page, `${size}-3errores`);

    // Guardar goes to the first one while something is wrong
    await guardar(page).click();
    await expect(card(page, 'Fila 11').getByRole('radio', { name: 'kg' })).toBeFocused();
    await card(page, 'Fila 11').getByRole('radio', { name: 'pza' }).check();
    await expect(card(page, 'Fila 11').getByText('Corregida')).toBeVisible();
    await expect(box(page).getByText('Falta corregir 2 filas')).toBeVisible();

    const cost = box(page).getByLabel('Costo sin IVA, Fila 13');
    await cost.fill('125');
    await cost.blur();
    await expect(card(page, 'Fila 13').getByText('Corregida')).toBeVisible();

    const twice = card(page, 'Fila 14');
    await expect(twice.getByText('Está repetido: ya viene en la fila 10.')).toBeVisible();
    await twice.getByRole('button', { name: 'Quitar fila', exact: true }).click();
    await expect(twice.getByText('No se va a importar')).toBeVisible();
    await expect(twice.getByRole('button', { name: 'Regresar fila' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(box(page).getByText('Falta corregir 1 fila')).toBeVisible();
    await twice.getByRole('button', { name: 'Quitar Fila 14' }).click();
    await expect(box(page).getByText('Todo listo para guardar')).toBeVisible();
    await look(page, `${size}-4listo`);

    // closing asks first
    await page.keyboard.press('Escape');
    await expect(box(page).getByText('¿Salir sin guardar?')).toBeVisible();
    await box(page).getByRole('button', { name: 'Seguir aquí' }).click();

    await expect(guardar(page)).toHaveText('Guardar 4 insumos');
    await guardar(page).click();
    await expect(page.getByText('4 insumos guardados')).toBeVisible();
    await expect(box(page)).toHaveCount(0);
    await expectCost(page, 'Queso panela', '$125.00 por kg');
    await expectCost(page, 'Jitomate', '$28.00 por kg');

    await page.getByRole('button', { name: 'Deshacer', exact: true }).click();
    await expect(page.getByText('Importación deshecha')).toBeVisible();
    await expect(row(page, 'Queso panela')).toHaveCount(0);
  });
}

test('a file that is not the template, and one with no rows', async ({ page }) => {
  await openImport(page);
  await upload(page, Buffer.from('%PDF-1.7'), 'Menú diciembre.pdf');
  await expect(box(page).getByRole('alert')).toHaveText(
    'Ese archivo no es la plantilla. Elige el Excel que descargaste.',
  );
  await look(page, 'laptop-2malo');
  await upload(page, sheetFile([]));
  await expect(box(page).getByRole('alert')).toHaveText(/^El archivo no trae insumos\./);
  await upload(page, sheetFile([['Achiote', 'kg', 95]]));
  await expect(guardar(page)).toHaveText('Guardar 1 insumo');
});

test('an ingredient you have keeps its cost, or takes the one of the file', async ({ page }) => {
  await openImport(page);
  await upload(
    page,
    sheetFile([
      ['Salsa verde (preparada)', 'kg', 30],
      ['Jitomate', 'kg', 31],
    ]),
  );
  // what a preparation costs comes from its recipe: its cost is left empty
  await expect(guardar(page)).toHaveText('Guardar');
  const prepared = box(page).getByLabel('Costo sin IVA, Fila 9');
  await prepared.fill('');
  await prepared.blur();
  await expect(card(page, 'Fila 9').getByText('Corregida')).toBeVisible();
  await expect(card(page, 'Fila 10')).toContainText('Ya lo tienes');
  await expect(card(page, 'Fila 10').getByRole('radio', { name: 'Dejar en $28.00' })).toBeChecked();
  await expect(box(page).getByText('No hay cambios que guardar')).toBeVisible();
  await expect(guardar(page)).toHaveCount(0);

  await card(page, 'Fila 10').getByRole('radio', { name: 'Cambiar a $31.00' }).check();
  await expect(guardar(page)).toHaveText('Guardar 1 insumo');
  await guardar(page).click();
  await expectCost(page, 'Jitomate', '$31.00 por kg');
  await page.getByRole('button', { name: 'Deshacer', exact: true }).click();
  await expectCost(page, 'Jitomate', '$28.00 por kg');
});

test('recipes: the dish and the ingredient are chosen, the rest is written', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openImport(page);
  await upload(
    page,
    sheetFile(
      [['Achiote', 'kg', 95]],
      [
        ['Tacos de pastor', 'Achiote', 5, 'g'],
        [DISH, 'Jitomatito', 'un poco', 'cda'],
      ],
    ),
  );
  await expect(box(page).getByText('Falta corregir 2 filas')).toBeVisible();
  await look(page, 'phone-5recetas');
  const first = card(page, 'Recetas, fila 9');
  await first.getByRole('searchbox', { name: 'Buscar platillo' }).fill('tacos al pastor');
  await first.getByRole('button', { name: DISH }).click();
  await expect(first.getByText('Corregida')).toBeVisible();
  await expect(first.getByRole('button', { name: /^Cambiar/ })).toBeFocused();
  const second = card(page, 'Recetas, fila 10');
  await second.getByRole('searchbox', { name: 'Buscar insumo' }).fill('jitomate');
  await second.getByRole('searchbox', { name: 'Buscar insumo' }).press('Enter');
  await second.getByRole('radio', { name: 'g', exact: true }).check();
  await second.getByLabel('Cantidad, Recetas, fila 10').fill('60');
  // Enter saves with what is still being written: it is checked first
  await second.getByLabel('Cantidad, Recetas, fila 10').press('Enter');
  await expect(page.getByText('1 insumo y 1 receta guardados')).toBeVisible();
});

test('it says which recipes change, and saves them', async ({ page }) => {
  await openImport(page);
  const four = ['Guacamole con totopos', 'Agua natural', 'Michelada', DISH];
  const recipes = (qty: number, dishes = four) => dishes.map((d) => [d, 'Jitomate', qty, 'g']);
  await upload(page, sheetFile([], recipes(60)));
  const line = box(page).getByText(/^Se cambia/);
  await guardar(page).click();
  await expect(page.getByText('4 recetas guardadas')).toBeVisible();

  const again = async (dishes: string[]) => {
    await page.getByRole('button', { name: 'Importar', exact: true }).click();
    await upload(page, sheetFile([], recipes(70, dishes)));
  };
  await again([DISH]);
  await expect(line).toHaveText(`Se cambia la receta de ${DISH}.`);
  await look(page, 'laptop-6cambia');
  await box(page).getByRole('button', { name: 'Cerrar' }).click();
  await box(page).getByRole('button', { name: 'Salir sin guardar' }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await again(four);
  await expect(line).toHaveText('Se cambian 4 recetas que ya tienes.');
  await line.click();
  await expect(box(page).getByText('Michelada', { exact: true })).toBeVisible();
  await look(page, 'phone-6cambian');
  await guardar(page).click();
  await expect(page.getByText('4 recetas guardadas').first()).toBeVisible();
});

test('without a connection the corrections stay, and a retry is the same import', async ({
  page,
}) => {
  await openImport(page);
  await upload(page, sheetFile([['Queso panela', 'kg', null]]));
  const cost = box(page).getByLabel('Costo sin IVA, Fila 9');
  await page.route('**/import/check', (route) => route.abort());
  await cost.fill('125');
  await guardar(page).click();
  await expect(box(page).getByText(/^No se pudo revisar\. Revisa tu conexión/)).toBeVisible();
  await expect(cost).toHaveValue('125');
  await page.unroute('**/import/check');

  const keys: (string | undefined)[] = [];
  let fail = true;
  await page.route('**/v1/ingredients/import', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (fail) await route.abort();
    else {
      await new Promise((r) => setTimeout(r, 300));
      await route.continue();
    }
  });
  await guardar(page).click();
  await expect(box(page).getByText(/^No se pudo guardar\. Revisa tu conexión/)).toBeVisible();
  await expect(cost).toHaveValue('125');
  fail = false;
  await guardar(page).dblclick();
  await expectCost(page, 'Queso panela', '$125.00 por kg');
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
});

test('a late answer never overwrites what was written after it', async ({ page }) => {
  await openImport(page);
  await upload(page, sheetFile([['Queso panela', 'kg', null]]));
  const cost = box(page).getByLabel('Costo sin IVA, Fila 9');
  const held: (() => void)[] = [];
  await page.route('**/import/check', async (route) => {
    if (held.length === 0) await new Promise<void>((go) => held.push(go));
    await route.continue();
  });
  await cost.fill('0'); // wrong, and its answer waits
  await cost.blur();
  await expect.poll(() => held.length).toBe(1);
  await cost.fill('125');
  await cost.blur();
  await expect(card(page, 'Fila 9').getByText('Corregida')).toBeVisible();
  const late = page.waitForResponse('**/import/check');
  held[0]?.();
  await late;
  await expect(cost).toHaveValue('125');
  await expect(card(page, 'Fila 9').getByText('Corregida')).toBeVisible();
});

test('the kitchen has no Importar', async ({ page }) => {
  await page.route('**/v1/**', (route) =>
    route.continue({
      headers: { ...route.request().headers(), authorization: 'Bearer mock-kitchen' },
    }),
  );
  await signInDemo(page, 'gerente');
  await navigation(page).getByRole('button', { name: 'Inventario' }).click();
  await expect(list(page).getByRole('listitem').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Importar' })).toHaveCount(0);
});
