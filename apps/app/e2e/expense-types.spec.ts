import { AxeBuilder } from '@axe-core/playwright';
import type { Locator, Route } from '@playwright/test';
import { expect, type Page, SCOPE_HEADER, test } from './scoped';
import { animationsEnded, navigation, openPlace, signInDemo } from './shell-helpers';

/**
 * Ajustes › Tipos de gasto y colores (#2057). Each test has a storeroom of its own in the mock
 * (`scoped`), which remembers the types. The settings are shared by every test, so the ones that
 * save a chart colour answer `/v1/settings` themselves. Screenshots go where SHOTS says.
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
const CATEGORIES = '/v1/finance/expense-categories';

const section = (page: Page) => page.getByRole('region', { name: 'Tipos de gasto y colores' });
const types = (page: Page) => section(page).getByRole('list', { name: 'Tipos de gasto' });
const row = (page: Page, name: string) => types(page).getByRole('button', { name });
const panel = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const save = (of: Locator) => of.getByRole('button', { name: 'Guardar', exact: true });

async function openTypes(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await openPlace(page, 'Ajustes');
  // On a narrow screen it is one tap from the top of the page (#2071).
  const view = page.getByRole('button', { name: 'Tipos de gasto y colores' });
  if ((page.viewportSize()?.width ?? 1280) <= 1100) await view.click();
  await expect(types(page).getByRole('listitem').first()).toBeVisible();
}
async function openExpense(page: Page): Promise<Locator> {
  await openPlace(page, 'Finanzas');
  await page.getByRole('tab', { name: 'Gastos', exact: true }).click();
  await page.getByRole('button', { name: /Nuevo gasto/ }).click();
  const sheet = panel(page, 'Nuevo gasto');
  await expect(sheet).toBeVisible();
  return sheet;
}
async function newType(page: Page): Promise<Locator> {
  await section(page).getByRole('button', { name: 'Nuevo tipo' }).click();
  const sheet = panel(page, 'Nuevo tipo de gasto');
  await expect(sheet).toBeVisible();
  return sheet;
}
const refuse = (route: Route, code: string, message_es: string) =>
  route.fulfill({ status: 409, json: { error: { code, message: 'x', message_es } } });
/** The save gets there and its answer does not come back. */
const loseAnswer = async (route: Route) => {
  await route.fetch();
  await route.abort();
};

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

for (const [name, size] of [
  ['1180', { width: 1180, height: 820 }],
  ['390', { width: 390, height: 844 }],
] as const) {
  test(`C1, C5 at ${name}: "Publicidad" in pink is in the list and in Nuevo gasto`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openTypes(page);
    await animationsEnded(page);
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/ajustes-${name}.png` });
    await section(page).scrollIntoViewIfNeeded();
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/tipos-${name}.png` });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    const sheet = await newType(page);
    const colors = sheet.getByRole('radiogroup', { name: 'Color' });
    await expect(colors.getByRole('radio')).toHaveCount(10);
    // the first one nobody uses
    await expect(colors.getByRole('radio', { name: 'Amarillo' })).toBeChecked();
    await sheet.getByLabel('Nombre').fill('Publicidad');
    await colors.getByText('Rosa').click();
    await expect(colors.getByRole('radio', { name: 'Rosa' })).toBeChecked();
    await expect(colors.locator('label').filter({ has: page.locator('svg') })).toHaveText('Rosa');
    await animationsEnded(page);
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/nuevo-tipo-${name}.png` });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText('Tipo de gasto guardado')).toBeVisible();
    await expect(row(page, 'Publicidad').locator('.category-chip')).toHaveCSS(
      'background-color',
      'rgb(243, 182, 208)',
    );
    const expense = await openExpense(page);
    await expect(
      expense.getByRole('group', { name: 'Categoría' }).getByRole('button', { name: 'Publicidad' }),
    ).toBeVisible();
  });
}

for (const width of [320, 360]) {
  test(`${String(width)} px wide: nothing leaves its card, with a long name too`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 740 });
    await openTypes(page);
    const sheet = await newType(page);
    await sheet.getByLabel('Nombre').fill(`Mantenimiento${'extraordinario'.repeat(6)}`);
    const out = (of: Locator) =>
      of.evaluate((box) => {
        const edge = box.getBoundingClientRect();
        return [...box.querySelectorAll('*:not(.sr-only)')]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && (r.right > edge.right + 0.5 || r.left < edge.left - 0.5);
          })
          .map((el) => el.outerHTML.slice(0, 80));
      });
    await animationsEnded(page);
    expect(await out(sheet)).toEqual([]);
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    await expect(types(page)).toContainText('extraordinario');
    expect(await out(section(page))).toEqual([]);
    if (SHOTS !== undefined) {
      await section(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/tipos-${String(width)}.png` });
    }
  });
}

test('C2: a name that is there says so beside the field, and nothing typed is lost', async ({
  page,
}) => {
  await openTypes(page);
  const sheet = await newType(page);
  const name = sheet.getByLabel('Nombre');
  await save(sheet).click();
  await expect(name).toHaveAccessibleDescription('Escribe el nombre');
  await name.fill('mantenimiénto ');
  await sheet.getByText('Lima').click();
  await save(sheet).click();
  await expect(name).toHaveAccessibleDescription('Ya existe');
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('mantenimiénto ');
  await expect(sheet.getByRole('radio', { name: 'Lima' })).toBeChecked();
  // one made by another person since this page opened: only the server knows
  await page.route(`**${CATEGORIES}`, (route) =>
    route.request().method() === 'POST'
      ? refuse(route, 'conflict', 'Ya hay una categoría con ese nombre. Usa otro nombre.')
      : route.continue(),
  );
  await name.fill('Anuncios');
  await save(sheet).click();
  await expect(name).toHaveAccessibleDescription('Ya existe');
  await expect(name).toHaveValue('Anuncios');
});

test('C3: an inactive type is not offered, and its expenses keep its name; it can come back', async ({
  page,
}) => {
  await openTypes(page);
  await row(page, 'Insumos varios').click();
  let sheet = panel(page, 'Cambiar tipo de gasto');
  await sheet.getByRole('button', { name: 'Desactivado' }).click();
  await save(sheet).click();
  await expect(sheet).toBeHidden();
  await expect(row(page, 'Insumos varios')).toContainText('Desactivado');
  await expect(types(page).getByRole('listitem').last()).toContainText('Insumos varios');

  const expense = await openExpense(page);
  const offered = expense.getByRole('group', { name: 'Categoría' });
  await expect(offered.getByRole('button', { name: 'Mantenimiento' })).toBeVisible();
  await expect(offered.getByRole('button', { name: 'Insumos varios' })).toHaveCount(0);
  await expense.getByRole('button', { name: 'Cerrar' }).click();
  const hielo = page.getByRole('list', { name: 'Gastos de este mes' }).getByRole('listitem');
  await expect(hielo.filter({ hasText: 'Hielo' })).toContainText('Insumos varios');

  await openPlace(page, 'Ajustes');
  await row(page, 'Insumos varios').click();
  sheet = panel(page, 'Cambiar tipo de gasto');
  await sheet.getByRole('button', { name: 'Activo', exact: true }).click();
  await save(sheet).click();
  await expect(row(page, 'Insumos varios')).toContainText('Variable');
});

test('C3: in Costos fijos and El mes, what has an inactive type keeps its name', async ({
  page,
}) => {
  await openTypes(page);
  for (const name of ['Renta', 'Insumos varios']) {
    await row(page, name).click();
    const sheet = panel(page, 'Cambiar tipo de gasto');
    await sheet.getByRole('button', { name: 'Desactivado' }).click();
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    await expect(row(page, name)).toContainText('Desactivado');
  }

  await openPlace(page, 'Finanzas');
  const lines = (list: string) => page.getByRole('list', { name: list }).getByRole('listitem');
  await page.getByRole('tab', { name: 'Costos fijos', exact: true }).click();
  const rent = lines('Costos fijos vigentes').filter({ hasText: 'Renta del local' });
  await expect.soft(rent.locator('.category-chip')).toHaveText('Renta');
  await page.getByRole('button', { name: /Renta del local/ }).click();
  const cost = page.getByRole('dialog');
  await expect.soft(cost.getByLabel('Categoría').locator('option:checked')).toHaveText('Renta');
  await cost.getByRole('button', { name: 'Cerrar' }).click();
  await expect(cost).toBeHidden();

  await page.getByRole('tab', { name: 'El mes', exact: true }).click();
  const spent = lines('Lo que se pagó en el mes');
  await expect(spent.filter({ hasText: 'Insumos varios' })).toHaveCount(1);
  await expect(spent.filter({ hasText: 'Sin categoría' })).toHaveCount(0);
});

test('C4: a type made inside Nuevo gasto is chosen, and the rest stays as it was', async ({
  page,
}) => {
  await signInDemo(page, 'dueño');
  const expense = await openExpense(page);
  for (const digit of ['1', '2', '5', '00'])
    await expense.getByRole('button', { name: digit, exact: true }).click();
  await expense.getByRole('button', { name: 'Tarjeta' }).click();
  await expense.getByText('Más detalles').click();
  await expense.getByLabel('Nota').fill('Volantes');
  await expense.getByRole('button', { name: 'Nuevo tipo' }).click();
  const sheet = panel(page, 'Nuevo tipo de gasto');
  await sheet.getByLabel('Nombre').fill('Publicidad');
  // the expense's keypad hears the keyboard: not while this panel is over it
  await sheet.getByRole('button', { name: 'Variable' }).focus();
  await page.keyboard.press('7');
  await animationsEnded(page);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/tipo-desde-gasto.png` });
  await save(sheet).click();
  await expect(sheet).toBeHidden();
  await expect(expense.getByRole('button', { name: 'Publicidad' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(expense.getByTestId('expense-amount')).toHaveText('$125.00');
  await expect(expense.getByRole('button', { name: 'Tarjeta' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(expense.getByLabel('Nota')).toHaveValue('Volantes');
  const posted = page.waitForRequest(
    (r) => r.url().endsWith('/v1/finance/expenses') && r.method() === 'POST',
  );
  await save(expense).click();
  expect((await posted).postDataJSON()).toMatchObject({ amount: 12500, description: 'Volantes' });
  await expect(page.getByRole('list', { name: 'Gastos de este mes' })).toContainText('Publicidad');
});

test('"Sin categoría" keeps its name and stays active; its colour changes', async ({ page }) => {
  await openTypes(page);
  const made = await newType(page);
  await made.getByLabel('Nombre').fill('Sin categoría');
  await save(made).click();
  await row(page, 'Sin categoría').click();
  const sheet = panel(page, 'Cambiar tipo de gasto');
  await expect(sheet.getByLabel('Nombre')).not.toBeEditable();
  await expect(sheet.getByRole('group', { name: 'Estado' })).toHaveCount(0);
  await expect(save(sheet)).toBeDisabled();
  await sheet.getByText('Gris').click();
  await save(sheet).click();
  await expect(row(page, 'Sin categoría').locator('.category-chip')).toHaveCSS(
    'background-color',
    'rgb(211, 217, 213)',
  );
});

test('C6: a manager has no Ajustes, so none of this', async ({ page }) => {
  await signInDemo(page, 'gerente');
  await navigation(page).getByRole('button', { name: /^Más/ }).click();
  const more = panel(page, 'Más');
  await expect(more.getByRole('button', { name: 'Dispositivos' })).toBeVisible();
  await expect(more.getByRole('button', { name: 'Ajustes' })).toHaveCount(0);
});

test.describe('C7: a save with no answer', () => {
  test('a new type: the panel stays, and Guardar again stores it once', async ({ page }) => {
    await openTypes(page);
    const keys: (string | undefined)[] = [];
    let lost = 2;
    await page.route(`**${CATEGORIES}`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      keys.push(route.request().headers()['idempotency-key']);
      if (lost-- > 1) return loseAnswer(route);
      // a proxy's page is no answer either
      if (lost === 0) return route.fulfill({ status: 404, body: '<html>' });
      return route.continue();
    });
    const sheet = await newType(page);
    await sheet.getByLabel('Nombre').fill('Publicidad');
    await save(sheet).click();
    await expect(sheet.getByRole('alert')).toContainText('No sabemos si se guardó');
    await expect(sheet.getByLabel('Nombre')).toBeDisabled();
    await expect(sheet.getByLabel('Nombre')).toHaveValue('Publicidad');
    await save(sheet).click();
    await expect.poll(() => keys.length).toBe(2);
    await expect(sheet.getByRole('alert')).toContainText('No sabemos si se guardó');
    await expect(page.getByText('Tipo de gasto guardado')).toHaveCount(0);
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    await expect(row(page, 'Publicidad')).toHaveCount(1);
    expect(new Set(keys).size).toBe(1);
  });

  test('a new type closed in doubt: the list is read again and shows it', async ({ page }) => {
    await openTypes(page);
    await page.route(`**${CATEGORIES}`, (route) =>
      route.request().method() === 'POST' ? loseAnswer(route) : route.continue(),
    );
    const sheet = await newType(page);
    await sheet.getByLabel('Nombre').fill('Publicidad');
    await save(sheet).click();
    await expect(sheet.getByRole('alert')).toBeVisible();
    await sheet.getByRole('button', { name: 'Cerrar' }).click();
    await sheet.getByRole('button', { name: 'Salir sin guardar' }).click();
    await expect(row(page, 'Publicidad')).toBeVisible();
    await expect(page.getByText('Tipo de gasto guardado')).toHaveCount(0);
  });

  test('a change: with the reading down too it stays in doubt, then it is saved', async ({
    page,
  }) => {
    await openTypes(page);
    let lost = true;
    let blind = true;
    await page.route(`**${CATEGORIES}/*`, async (route) => {
      const method = route.request().method();
      if (method === 'PATCH' && lost) {
        lost = false;
        return loseAnswer(route);
      }
      if (method === 'GET' && blind) {
        blind = false;
        return route.abort();
      }
      return route.continue();
    });
    await row(page, 'Renta').click();
    const sheet = panel(page, 'Cambiar tipo de gasto');
    await sheet.getByLabel('Nombre').fill('Local');
    for (let tries = 0; tries < 2; tries += 1) {
      await save(sheet).click();
      await expect(sheet.getByRole('alert')).toContainText('No sabemos si se guardó');
      await expect(sheet.getByLabel('Nombre')).toBeDisabled();
    }
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    await expect(row(page, 'Local')).toBeVisible();
    await expect(row(page, 'Renta')).toHaveCount(0);
  });
});

test('two people change one type: theirs stays, except in what was touched here', async ({
  page,
}) => {
  await openTypes(page);
  await row(page, 'Renta').click();
  const sheet = panel(page, 'Cambiar tipo de gasto');
  await sheet.getByText('Lima').click();
  let theirs = true;
  await page.route(`**${CATEGORIES}/*`, async (route) => {
    if (route.request().method() === 'PATCH' && theirs) {
      theirs = false;
      await route.fetch({ postData: { name: 'Local', kind: 'variable' } });
    }
    return route.continue();
  });
  await save(sheet).click();
  await expect(sheet.getByRole('alert')).toContainText('cambió desde que la viste');
  await expect(sheet.getByLabel('Nombre')).toHaveValue('Local');
  await expect(sheet.getByRole('button', { name: 'Variable' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(sheet.getByRole('radio', { name: 'Lima' })).toBeChecked();
  await save(sheet).click();
  await expect(sheet).toBeHidden();
  await expect(row(page, 'Local')).toContainText('Variable');
});

test('two people rename one type: the other name shows before anything goes over it', async ({
  page,
}) => {
  await openTypes(page);
  await row(page, 'Renta').click();
  const sheet = panel(page, 'Cambiar tipo de gasto');
  await sheet.getByLabel('Nombre').fill('Local');
  await sheet.getByText('Lima').click();
  let theirs = true;
  await page.route(`**${CATEGORIES}/*`, async (route) => {
    if (route.request().method() === 'PATCH' && theirs) {
      theirs = false;
      await route.fetch({ postData: { name: 'Alquiler' } });
    }
    return route.continue();
  });
  await save(sheet).click();
  await expect(sheet.getByRole('alert')).toContainText('cambió desde que la viste');
  await expect(sheet.getByLabel('Nombre')).toHaveValue('Alquiler');
  await expect(sheet.getByRole('radio', { name: 'Lima' })).toBeChecked();
  await save(sheet).click();
  await expect(sheet).toBeHidden();
  await expect(row(page, 'Alquiler')).toBeVisible();
});

test('a change with no answer that another person put back: theirs shows, and it is not sent again', async ({
  page,
}) => {
  await openTypes(page);
  let first = true;
  await page.route(`**${CATEGORIES}/*`, async (route) => {
    if (route.request().method() !== 'PATCH' || !first) return route.continue();
    first = false;
    await route.fetch();
    await route.fetch({ postData: { name: 'Renta' } });
    return route.abort();
  });
  await row(page, 'Renta').click();
  const sheet = panel(page, 'Cambiar tipo de gasto');
  await sheet.getByLabel('Nombre').fill('Local');
  await save(sheet).click();
  await expect(sheet.getByRole('alert')).toContainText('No sabemos si se guardó');
  await save(sheet).click();
  await expect(sheet.getByRole('alert')).toContainText('cambió desde que la viste');
  await expect(sheet.getByLabel('Nombre')).toHaveValue('Renta');
  await expect(sheet.getByLabel('Nombre')).toBeEditable();
  await expect(save(sheet)).toBeDisabled();
});

test('"+ Nuevo tipo" waits while the expense is being saved', async ({ page }) => {
  await signInDemo(page, 'dueño');
  const expense = await openExpense(page);
  await expense.getByRole('button', { name: '5', exact: true }).click();
  await expense.getByRole('button', { name: 'Mantenimiento' }).click();
  await expense.getByRole('button', { name: 'Tarjeta' }).click();
  let go: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (go = resolve));
  await page.route('**/v1/finance/expenses', async (route) => {
    if (route.request().method() === 'POST') await held;
    return route.continue();
  });
  const another = expense.getByRole('button', { name: 'Nuevo tipo' });
  await expect(another).toBeEnabled();
  await save(expense).click();
  await expect(another).toBeDisabled();
  go();
  await expect(expense).toBeHidden();
});

test('a type deactivated by another person while Nuevo gasto is open: it says so, and another is chosen', async ({
  page,
}) => {
  await signInDemo(page, 'dueño');
  const read = page.waitForResponse((r) => r.url().includes(CATEGORIES));
  const expense = await openExpense(page);
  const { items } = (await (await read).json()) as { items: { id: string; name: string }[] };
  const gone = items.find((c) => c.name === 'Mantenimiento')?.id ?? '';
  await expense.getByRole('button', { name: '5', exact: true }).click();
  await expense.getByRole('button', { name: 'Mantenimiento' }).click();
  await expense.getByRole('button', { name: 'Tarjeta' }).click();
  await page.evaluate(
    async ([url, scope]) => {
      await fetch(url ?? '', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-mock-scope': scope ?? '' },
        body: '{"is_active":false}',
      });
    },
    [`${CATEGORIES}/${gone}`, (await (await read).request().allHeaders())[SCOPE_HEADER]],
  );
  await save(expense).click();
  const category = expense.getByRole('group', { name: 'Categoría' });
  await expect(expense.getByRole('alert')).toHaveText('Este tipo ya no se ofrece. Elige otro.');
  await expect(category.getByRole('button', { name: 'Mantenimiento' })).toHaveCount(0);
  await expect(save(expense)).toBeDisabled();
  await expect(expense.getByTestId('expense-amount')).toHaveText('$0.05');
  await category.getByRole('button', { name: 'Insumos varios' }).click();
  await expect(expense.getByRole('alert')).toHaveCount(0);
  await save(expense).click();
  await expect(expense).toBeHidden();
  await expect(page.getByText('Gasto guardado')).toBeVisible();
});

test('a supplier archived by another person while Nuevo gasto is open: it stays in sight', async ({
  page,
}) => {
  let archived = false;
  await page.route(/\/v1\/suppliers/, async (route) => {
    const answer = await route.fetch();
    const list = (await answer.json()) as { items: { name: string; is_active: boolean }[] };
    const items = list.items.map((s) => ({ ...s, is_active: !(archived && s === list.items[0]) }));
    await route.fulfill({ response: answer, json: { ...list, items } });
  });
  await page.route(/\/v1\/finance\/expenses$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    archived = true;
    const message_es = 'Revisa los datos e intenta de nuevo.';
    const error = { code: 'validation_error', message: 'supplier_id', message_es };
    return route.fulfill({ status: 422, json: { error } });
  });
  await signInDemo(page, 'dueño');
  const expense = await openExpense(page);
  await expense.getByRole('button', { name: '5', exact: true }).click();
  await expense.getByRole('button', { name: 'Mantenimiento' }).click();
  await expense.getByRole('button', { name: 'Tarjeta' }).click();
  await expense.getByText('Más detalles').click();
  const supplier = expense.getByLabel('Proveedor');
  await supplier.selectOption({ index: 1 });
  const id = await supplier.inputValue();
  const again = page.waitForResponse((r) => r.url().includes('/v1/suppliers'));
  await save(expense).click();
  await again;
  await expect(expense.getByRole('alert')).toBeVisible();
  await animationsEnded(page);
  await expect(supplier).toHaveValue(id);
});

test('Ajustes still opens when the file of the types does not arrive', async ({ page }) => {
  await page.route(/ExpenseColors/, (route) => route.abort());
  await signInDemo(page, 'dueño');
  await openPlace(page, 'Ajustes');
  await expect(page.getByRole('heading', { name: 'Ajustes del restaurante' })).toBeVisible();
  await expect(page.getByText('No se pudo cargar esta sección')).toBeVisible();
});

test.describe('the colours of the charts', () => {
  interface Settings {
    version: number;
    chart_colors: Record<string, string>;
    tip_presets_pct: string[];
  }

  /** The settings of this test only, checked as the API does. */
  async function ownSettings(page: Page) {
    const mine: { now: Settings | null; sent: Record<string, unknown>[]; lose: boolean } = {
      now: null,
      sent: [],
      lose: false,
    };
    await page.route('**/v1/settings', async (route) => {
      if (mine.now === null) {
        const answer = await page.request.get('/v1/settings');
        mine.now ??= (await answer.json()) as Settings;
      }
      if (route.request().method() === 'PATCH') {
        const body = route.request().postDataJSON() as Partial<Settings>;
        mine.sent.push(body);
        if (body.version !== mine.now.version)
          return refuse(route, 'version_conflict', 'Los ajustes cambiaron desde que los viste.');
        mine.now = { ...mine.now, ...body, version: mine.now.version + 1 };
        if (mine.lose) {
          mine.lose = false;
          return route.abort();
        }
      }
      return route.fulfill({ json: mine.now });
    });
    return mine;
  }
  const concept = (page: Page, name: string) =>
    section(page)
      .getByRole('list', { name: 'Colores de las gráficas' })
      .getByRole('button', { name });

  test('one colour changes and the other five go as they are; the form beside still saves', async ({
    page,
  }) => {
    const mine = await ownSettings(page);
    await openTypes(page);
    const before = mine.now?.chart_colors;
    await page.getByLabel('Propinas sugeridas (%)').fill('10, 12');
    await concept(page, 'Nómina').click();
    const sheet = panel(page, 'Nómina');
    await sheet.getByText('Azul').click();
    await animationsEnded(page);
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/color-nomina.png` });
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    await expect(concept(page, 'Nómina')).toContainText('Azul');
    expect(mine.now?.chart_colors).toEqual({ ...before, payroll: 'azul' });
    // what was typed in the form is there, and saving it is not a conflict with oneself
    await expect(page.getByLabel('Propinas sugeridas (%)')).toHaveValue('10, 12');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados. Ya puedes crear el QR.')).toBeVisible();
    expect(mine.now?.tip_presets_pct).toEqual(['10', '12']);
    expect(mine.now?.chart_colors.payroll).toBe('azul');
  });

  test('no answer: the panel stays, and Guardar again finds it stored', async ({ page }) => {
    const mine = await ownSettings(page);
    await openTypes(page);
    await concept(page, 'Comisiones').click();
    const sheet = panel(page, 'Comisiones');
    await sheet.getByText('Durazno').click();
    mine.lose = true;
    await save(sheet).click();
    await expect(sheet.getByRole('alert')).toContainText('No sabemos si se guardó');
    await expect(sheet.getByRole('radio', { name: 'Durazno' })).toBeDisabled();
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    await expect(concept(page, 'Comisiones')).toContainText('Durazno');
  });

  test('closed with no answer: the form beside keeps what was typed and saves', async ({
    page,
  }) => {
    const mine = await ownSettings(page);
    await openTypes(page);
    await page.getByLabel('Propinas sugeridas (%)').fill('10, 12');
    await concept(page, 'Nómina').click();
    const sheet = panel(page, 'Nómina');
    await sheet.getByText('Azul').click();
    mine.lose = true;
    await save(sheet).click();
    await expect(sheet.getByRole('alert')).toContainText('No sabemos si se guardó');
    await sheet.getByRole('button', { name: 'Cerrar' }).click();
    await sheet.getByRole('button', { name: 'Salir sin guardar' }).click();
    await expect(concept(page, 'Nómina')).toContainText('Azul');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados. Ya puedes crear el QR.')).toBeVisible();
    expect(mine.now).toMatchObject({
      tip_presets_pct: ['10', '12'],
      chart_colors: { payroll: 'azul' },
    });
  });

  test('another person changed that colour: theirs shows, and nothing goes over it', async ({
    page,
  }) => {
    const mine = await ownSettings(page);
    await openTypes(page);
    await concept(page, 'Gastos').click();
    const sheet = panel(page, 'Gastos');
    await sheet.getByText('Durazno').click();
    if (mine.now === null) throw new Error('the settings were not read');
    const { version, chart_colors } = mine.now;
    mine.now = {
      ...mine.now,
      version: version + 1,
      chart_colors: { ...chart_colors, expenses: 'gris', supplies: 'lima' },
    };
    await save(sheet).click();
    await expect(sheet.getByRole('alert')).toContainText('Los ajustes cambiaron');
    await expect(sheet.getByRole('radio', { name: 'Gris' })).toBeChecked();
    await expect(save(sheet)).toBeDisabled();
    await sheet.getByText('Durazno').click();
    await save(sheet).click();
    await expect(sheet).toBeHidden();
    expect(mine.now.chart_colors).toMatchObject({ expenses: 'durazno', supplies: 'lima' });
  });
});
