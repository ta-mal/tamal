import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './scoped';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/**
 * "Nuevo insumo" (#2068), against the mock API. One Guardar is up to four requests: the supplier,
 * the storage area, the ingredient and its first amount. The mock answers an `Idempotency-Key`
 * again as the real API does; the keys are checked here too, because they are what keeps a retry
 * from creating anything twice (`apps/api/tests/pos/test_stock_route_db.py` has the server's half).
 */
const box = (page: Page) => page.getByRole('dialog', { name: 'Nuevo insumo', exact: true });
const row = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Insumos', exact: true })
    .getByRole('button', { name: new RegExp(`^${name}`) });
const save = (page: Page) =>
  box(page).getByRole('button', { name: 'Guardar', exact: true }).click();
const LISTS = /\/v1\/(ingredients|inventory\/stock)(\?|$)/;
const WRITES = /\/v1\/(suppliers|storage-areas|ingredients|inventory\/adjustments)$/;
const NO_ANSWER = 'No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.';

async function openInventory(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  const more = navigation(page).getByRole('button', { name: 'Más' });
  if (await more.isVisible()) {
    await more.click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Inventario/ })
      .click();
  } else await navigation(page).getByRole('button', { name: 'Inventario' }).click();
  await expect(row(page, 'Aguacate Hass')).toBeVisible();
}
async function openNew(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Nuevo insumo', exact: true }).click();
  await expect(box(page).getByLabel('Almacén')).toBeVisible();
}
/** A box of 12 cans of 355 ml, and two of them. */
async function fillBox(page: Page, name = 'Refresco de cola'): Promise<void> {
  const b = box(page);
  await b.getByLabel('Nombre').fill(name);
  await b.getByLabel('Unidad', { exact: true }).selectOption('caja');
  await b.getByLabel('Cantidad', { exact: true }).fill('2');
  await b.getByLabel('Cada caja trae', { exact: true }).fill('12');
  await b.getByLabel('Medida de lo que trae cada caja').selectOption('lata');
  await b.getByLabel('Cada lata trae', { exact: true }).fill('355');
  await b.getByLabel('Costo por caja, sin IVA').fill('213');
}
async function writeNew(page: Page, label: 'Almacén' | 'Proveedor', name: string): Promise<void> {
  await box(page).getByLabel(label).selectOption(`+ Nuevo ${label.toLowerCase()}`);
  await box(page).getByLabel(`Nuevo ${label.toLowerCase()}`).fill(name);
}
const choices = (page: Page, label: string) =>
  box(page).getByLabel(label).locator('option').allTextContents();

interface Sent {
  what: string;
  key: string | undefined;
  body: Record<string, unknown>;
}
/** Every create that leaves the page, in order. */
function creates(page: Page): Sent[] {
  const sent: Sent[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'POST' || !WRITES.test(r.url())) return;
    sent.push({
      what: r.url().split('/').at(-1) ?? '',
      key: r.headers()['idempotency-key'],
      body: r.postDataJSON() as Record<string, unknown>,
    });
  });
  return sent;
}
test('C1: two boxes of 12 cans of 355 ml are 8.52 L, and it is bought by the box', async ({
  page,
}) => {
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  await box(page).getByLabel('Mínimo (caja)').fill('1');
  await box(page).getByLabel('Máximo (caja)').fill('4');
  await save(page);
  await expect(page.getByText('Insumo guardado: Refresco de cola')).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await expect(row(page, 'Refresco de cola')).toHaveText(/8\.52 L.*4\.26 L.*17\.04 L/);
  expect(sent.map((s) => s.what)).toEqual(['ingredients', 'adjustments']);
  expect(sent[0]?.body).toMatchObject({
    base_unit: 'ml',
    unit_cost: '0.05',
    purchase_units: [
      { name: 'caja', qty_base: '4260', is_default: true },
      { name: 'lata', qty_base: '355', is_default: false },
    ],
  });
  expect(sent[1]?.body).toMatchObject({
    kind: 'opening_balance',
    lines: [{ qty: '2', unit: 'caja' }],
  });

  await row(page, 'Refresco de cola').click();
  const panel = page.getByRole('dialog', { name: 'Refresco de cola' });
  await expect(panel.getByRole('list', { name: 'Últimos movimientos' })).toHaveText(
    /Cantidad inicial.*\+8\.52 L/,
  );
  await panel.getByRole('button', { name: 'Cerrar' }).click();

  // and it comes in by the box
  await page.getByRole('button', { name: 'Llegó mercancía', exact: true }).click();
  const receipt = page.getByRole('dialog', { name: 'Llegó mercancía' });
  await receipt.getByRole('searchbox').fill('refresco');
  await receipt.getByRole('searchbox').press('Enter');
  await receipt.getByRole('radio', { name: 'caja', exact: true }).check();
  await receipt.getByLabel('¿Cuánto llegó? caja').fill('1');
  await receipt.getByLabel('¿Cuánto pagaste?').fill('213');
  await receipt.getByRole('button', { name: 'Guardar llegada' }).click();
  await expect(row(page, 'Refresco de cola')).toContainText('12.78 L');
});

test('kilos with nothing else: no pack, no amount and no level are sent', async ({ page }) => {
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  await box(page).getByLabel('Nombre').fill('Epazote');
  await box(page).getByLabel('Costo por kg, sin IVA').fill('32.5');
  await save(page);
  await expect(row(page, 'Epazote')).toBeVisible();
  expect(sent.map((s) => s.what)).toEqual(['ingredients']);
  expect(sent[0]?.body).toEqual({
    name: 'Epazote',
    base_unit: 'g',
    purchase_units: [],
    unit_cost: '0.0325',
    yield_pct: '100',
  });
});

test('C2: a supplier and a storage area written here are created and are the ones it has', async ({
  page,
}) => {
  const sent = creates(page);
  const made: { id: string; name: string }[] = [];
  page.on('response', (r) => {
    if (r.request().method() === 'POST' && /\/(suppliers|storage-areas)$/.test(r.url())) {
      void r.json().then((j) => made.push(j as { id: string; name: string }));
    }
  });
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  await writeNew(page, 'Almacén', 'Cava');
  await writeNew(page, 'Proveedor', '  Refrescos del Valle ');
  await save(page);
  await expect(row(page, 'Refresco de cola')).toContainText('8.52 L');
  const id = (name: string) => made.find((m) => m.name === name)?.id;
  expect(id('Cava')).toBeDefined();
  expect(id('Refrescos del Valle')).toBeDefined();
  expect(sent[2]?.body).toMatchObject({
    default_supplier_id: id('Refrescos del Valle'),
    levels: [{ storage_area_id: id('Cava') }],
  });
  await openNew(page);
  expect(await choices(page, 'Proveedor')).toContain('Refrescos del Valle');
  expect(await choices(page, 'Almacén')).toContain('Cava');
});

test('C3: a name that is there, whatever its capitals and spaces, is offered', async ({ page }) => {
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  for (const label of ['Proveedor', 'Almacén'] as const) {
    const name = (await choices(page, label))[1] ?? '';
    await writeNew(page, label, `  ${name.toUpperCase().replace(' ', '   ')} `);
    await expect(box(page).getByText(`Ya tienes “${name}”.`)).toBeVisible();
    await save(page);
    await box(page)
      .getByRole('button', { name: `Usar “${name}”` })
      .click();
    await expect(box(page).getByLabel(label).locator('option:checked')).toHaveText(name);
    await expect(box(page).getByLabel(label)).toBeFocused();
  }
  expect(sent).toEqual([]);
});

test('C3: one that another tablet made while this was open is offered, not made again', async ({
  page,
}) => {
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  await writeNew(page, 'Proveedor', 'refrescos DEL valle');
  await page.route(/\/v1\/suppliers(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const all = (await response.json()) as { items: object[] };
    const theirs = { ...all.items[0], id: crypto.randomUUID(), name: 'Refrescos del Valle' };
    return route.fulfill({ response, json: { ...all, items: [...all.items, theirs] } });
  });
  await save(page);
  await expect(box(page).getByText('Ya tienes “Refrescos del Valle”.')).toBeVisible();
  await expect(box(page).getByRole('button', { name: 'Usar “Refrescos del Valle”' })).toBeVisible();
  expect(sent).toEqual([]);
});

for (const step of ['ingredients', 'adjustments'] as const)
  test(`C5: ${step} is stored and its answer is lost, with the lists up: its own name is not a repeated one`, async ({
    page,
  }) => {
    await openInventory(page);
    await openNew(page);
    await fillBox(page);
    let lost = false;
    await page.route(WRITES, async (route) => {
      if (lost || !route.request().url().endsWith(`/${step}`)) return route.fallback();
      if (route.request().method() !== 'POST') return route.fallback();
      lost = true;
      await route.fetch();
      return route.abort();
    });
    await save(page);
    await expect(box(page).getByText(/No sabemos si/)).toBeVisible();
    await expect(page.getByText('Refresco de cola', { exact: true })).toHaveCount(1); // the list behind
    await expect(box(page).getByText(/^Ya tienes/)).toHaveCount(0);
    await save(page);
    await expect(row(page, 'Refresco de cola')).toHaveCount(1);
    await expect(row(page, 'Refresco de cola')).toContainText('8.52 L');
  });

test('its first amount is not let through: the panel says it was saved without it, and why', async ({
  page,
}) => {
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  let blocked = true;
  await page.route('**/v1/inventory/adjustments', (route) => {
    const error = { code: 'forbidden', message: 'x', message_es: 'No tienes permiso.' };
    return blocked ? route.fulfill({ status: 403, json: { error } }) : route.fallback();
  });
  await save(page);
  await expect(
    box(page).getByText('Refresco de cola se guardó sin su cantidad. No tienes permiso.'),
  ).toBeVisible();
  blocked = false;
  await save(page);
  await expect(row(page, 'Refresco de cola')).toContainText('8.52 L');
});

test('C4: a pack with no amount says so in its field, and nothing is sent', async ({ page }) => {
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  await box(page).getByLabel('Cada caja trae', { exact: true }).fill('');
  await save(page);
  await expect(box(page).getByText('Escribe cuánto trae cada caja.')).toBeVisible();
  await expect(box(page).getByLabel('Cada caja trae', { exact: true })).toBeFocused();
  await box(page).getByLabel('Cada caja trae', { exact: true }).fill('12');
  await box(page).getByLabel('Cada lata trae', { exact: true }).fill('0');
  await expect(box(page).getByText('Escribe cuánto trae cada lata.')).toBeVisible();
  // more than the database keeps
  await box(page).getByLabel('Cada lata trae', { exact: true }).fill('999999999');
  await save(page);
  await expect(box(page).getByText('Esa cantidad no se puede guardar. Revísala.')).toBeVisible();
  expect(sent).toEqual([]);
});

const STEPS = ['suppliers', 'storage-areas', 'ingredients', 'adjustments'] as const;
for (const step of STEPS) {
  for (const how of ['never arrives', 'is stored and its answer is lost'] as const) {
    test(`C5: ${step} ${how}, with the lists down too: a retry creates nothing twice`, async ({
      page,
    }) => {
      const sent = creates(page);
      await openInventory(page);
      await openNew(page);
      await fillBox(page);
      await writeNew(page, 'Almacén', 'Cava');
      await writeNew(page, 'Proveedor', 'Refrescos del Valle');
      let down = false;
      await page.route(LISTS, (route) =>
        down && route.request().method() === 'GET' ? route.abort() : route.fallback(),
      );
      let fails = 2;
      await page.route(WRITES, async (route) => {
        const { method, url } = { method: route.request().method(), url: route.request().url() };
        if (method !== 'POST' || !url.endsWith(`/${step}`) || fails === 0) return route.fallback();
        fails -= 1;
        down = true;
        if (how !== 'never arrives') await route.fetch();
        return route.abort();
      });
      const said = box(page).getByText(
        step === 'adjustments'
          ? 'El insumo se guardó. No sabemos si su cantidad también. Revisa tu conexión e intenta de nuevo.'
          : NO_ANSWER,
      );
      for (const left of [1, 0]) {
        await save(page);
        await expect.poll(() => fails).toBe(left);
        await expect(said).toBeVisible();
        // what may be stored cannot be changed under it
        await expect(box(page).getByLabel('Nombre')).toBeDisabled();
        await expect(page.getByText(/^Insumo guardado/)).toHaveCount(0);
      }
      down = false;
      await save(page);
      await expect(page.getByText('Insumo guardado: Refresco de cola')).toBeVisible();
      await expect(box(page)).toHaveCount(0);
      await expect(row(page, 'Refresco de cola')).toContainText('8.52 L');
      await expect(row(page, 'Refresco de cola')).toHaveCount(1);

      for (const each of STEPS) {
        const of = sent.filter((s) => s.what === each);
        expect(of, each).toHaveLength(each === step ? 3 : 1);
        expect(new Set(of.map((s) => s.key)).size, each).toBe(1);
        expect(new Set(of.map((s) => JSON.stringify(s.body))).size, each).toBe(1);
      }
      await openNew(page);
      const names = [...(await choices(page, 'Proveedor')), ...(await choices(page, 'Almacén'))];
      expect(names.filter((n) => n === 'Refrescos del Valle' || n === 'Cava')).toHaveLength(2);
    });
  }
}

test('C5: the ingredient is refused after its supplier was made: it is kept, and can be corrected', async ({
  page,
}) => {
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  await writeNew(page, 'Proveedor', 'Refrescos del Valle');
  let refuse = true;
  await page.route('**/v1/ingredients', (route) => {
    if (route.request().method() !== 'POST' || !refuse) return route.fallback();
    refuse = false;
    const error = { code: 'validation_error', message: 'x', message_es: 'Revisa los datos.' };
    return route.fulfill({ status: 422, json: { error } });
  });
  await save(page);
  await expect(box(page).getByText('Revisa los datos.')).toBeVisible();
  await expect(box(page).getByLabel('Proveedor').locator('option:checked')).toHaveText(
    'Refrescos del Valle',
  );
  await box(page).getByLabel('Nombre').fill('Refresco de limón');
  // another new one needs a key of its own
  await writeNew(page, 'Proveedor', 'Bebidas del Centro');
  await save(page);
  await expect(row(page, 'Refresco de limón')).toContainText('8.52 L');
  const suppliers = sent.filter((s) => s.what === 'suppliers');
  expect(suppliers.map((s) => s.body.name)).toEqual(['Refrescos del Valle', 'Bebidas del Centro']);
  expect(new Set(suppliers.map((s) => s.key)).size).toBe(2);
});

test('its first amount is refused: the panel says so and never says it is saved with it', async ({
  page,
}) => {
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  await page.route('**/v1/inventory/adjustments', (route) => {
    const error = { code: 'conflict', message: 'x', message_es: 'Ya tiene movimientos.' };
    return route.fulfill({ status: 409, json: { error } });
  });
  await save(page);
  await expect(
    page.getByText('Refresco de cola se guardó sin su cantidad. Ya tiene movimientos.'),
  ).toBeVisible();
  await expect(page.getByText(/^Insumo guardado/)).toHaveCount(0);
  await expect(box(page)).toHaveCount(0);
  await expect(row(page, 'Refresco de cola')).toBeVisible();
});

test('closed with no answer and opened again over an old list: it is not made twice', async ({
  page,
}) => {
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  await fillBox(page);
  let down = false;
  await page.route(LISTS, (route) =>
    down && route.request().method() === 'GET' ? route.abort() : route.fallback(),
  );
  await page.route('**/v1/ingredients', async (route) => {
    if (route.request().method() !== 'POST' || down) return route.fallback();
    down = true;
    await route.fetch();
    return route.abort();
  });
  await save(page);
  await expect(box(page).getByText(NO_ANSWER)).toBeVisible();
  await box(page).getByRole('button', { name: 'Cerrar' }).click();
  await box(page).getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(page.getByText(/^No se pudo cargar/)).toBeVisible();

  await openNew(page);
  await fillBox(page, 'refresco de COLA');
  // the list cannot be read, so nothing is sent
  await save(page);
  await expect(box(page).getByText(/^No se pudo guardar/)).toBeVisible();
  await expect(box(page).getByLabel('Nombre')).toBeEnabled();
  down = false;
  await save(page);
  await expect(box(page).getByText(/^Ya tienes “Refresco de cola”/)).toBeVisible();
  await expect(box(page).getByLabel('Nombre')).toBeEnabled();
  await box(page).getByRole('button', { name: 'Cerrar' }).click();
  await box(page).getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(row(page, 'Refresco de cola')).toHaveCount(1);
  expect(sent.filter((s) => s.what === 'ingredients')).toHaveLength(1);
});

test('C6: without `purchasing.write` a supplier is chosen and not made', async ({ page }) => {
  // no role of today has one without the other, so the app is served a table where one does
  await page.route(/\/generated\/contract\.ts/, async (route) => {
    const response = await route.fetch();
    const [before, roles] = (await response.text()).split('const ROLE_PERMISSIONS');
    const body = `${before ?? ''}const ROLE_PERMISSIONS${(roles ?? '').replace(/["']purchasing\.write["'],?/g, '')}`;
    await route.fulfill({ response, body });
  });
  const sent = creates(page);
  await openInventory(page);
  await openNew(page);
  const names = await choices(page, 'Proveedor');
  expect(names.length).toBeGreaterThan(1);
  expect(names).not.toContain('+ Nuevo proveedor');
  expect(await choices(page, 'Almacén')).toContain('+ Nuevo almacén');
  await fillBox(page);
  await box(page)
    .getByLabel('Proveedor')
    .selectOption(names[1] ?? '');
  await save(page);
  await expect(row(page, 'Refresco de cola')).toBeVisible();
  expect(sent[0]?.body.default_supplier_id).toEqual(expect.any(String));
});

test('a server with no list of suppliers leaves only that field out', async ({ page }) => {
  await page.route(/\/v1\/suppliers(\?|$)/, (route) => {
    const error = { code: 'not_found', message: 'x', message_es: 'No existe.' };
    return route.fulfill({ status: 404, json: { error } });
  });
  await openInventory(page);
  await openNew(page);
  await expect(box(page).getByLabel('Proveedor')).toHaveCount(0);
  await fillBox(page);
  await save(page);
  await expect(row(page, 'Refresco de cola')).toContainText('8.52 L');
});

/** What a proxy says while the API is away: a 404 that is not the API's own. */
const PROXY_404 = { status: 404, contentType: 'text/html', body: '<h1>404 Not Found</h1>' };

test("a proxy's 404 does not hide the suppliers: it says so and asks again", async ({ page }) => {
  let away = true;
  await page.route(/\/v1\/suppliers(\?|$)/, (route) =>
    away ? route.fulfill(PROXY_404) : route.fallback(),
  );
  await openInventory(page);
  await page.getByRole('button', { name: 'Nuevo insumo', exact: true }).click();
  const again = box(page).getByRole('button', { name: 'Intentar de nuevo' });
  await expect(again).toBeVisible();
  away = false;
  await again.click();
  await expect(box(page).getByLabel('Proveedor')).toBeVisible();
});

for (const step of ['ingredients', 'adjustments'] as const) {
  test(`${step} is stored, its answer is lost and a proxy answers 404 to the retry: still not known`, async ({
    page,
  }) => {
    await openInventory(page);
    await openNew(page);
    await fillBox(page);
    let tries = 0;
    await page.route(WRITES, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      if (!route.request().url().endsWith(`/${step}`)) return route.fallback();
      tries += 1;
      if (tries === 1) {
        await route.fetch();
        return route.abort();
      }
      return tries === 2 ? route.fulfill(PROXY_404) : route.fallback();
    });
    for (const n of [1, 2]) {
      await save(page);
      await expect.poll(() => tries).toBe(n);
      await expect(box(page).getByRole('button', { name: 'Guardar', exact: true })).toBeEnabled();
      await expect(box(page).getByLabel('Nombre')).toBeDisabled();
      await expect(page.getByText(/se guardó sin su cantidad/)).toHaveCount(0);
    }
    await save(page);
    await expect(page.getByText('Insumo guardado: Refresco de cola')).toBeVisible();
    await expect(row(page, 'Refresco de cola')).toHaveCount(1);
    await expect(row(page, 'Refresco de cola')).toContainText('8.52 L');
  });
}

test('with two branches it says which one, and everything goes to it', async ({ page }) => {
  const other = '00000000-0000-4000-8000-000000002068';
  await page.route(/\/v1\/locations(\?|$)/, async (route) => {
    const response = await route.fetch();
    const all = (await response.json()) as { items: object[] };
    const items = [...all.items, { ...all.items[0], id: other, name: 'Del Valle' }];
    await route.fulfill({ response, json: { ...all, items } });
  });
  const sent = creates(page);
  await openInventory(page);
  await page.getByRole('combobox').first().selectOption('Del Valle');
  await expect(row(page, 'Aguacate Hass')).toBeVisible();
  await openNew(page);
  await expect(box(page).locator('.inv-facts')).toHaveText('SucursalDel Valle');
  // the storage areas of the first branch are not offered
  expect(await choices(page, 'Almacén')).toEqual(['Sin almacén', '+ Nuevo almacén']);
  await fillBox(page);
  await box(page).getByLabel('Mínimo (caja)').fill('1');
  await writeNew(page, 'Almacén', 'Cava');
  await save(page);
  await expect(box(page)).toHaveCount(0);
  expect(sent.map((s) => s.what)).toEqual(['storage-areas', 'ingredients', 'adjustments']);
  expect(sent[0]?.body.location_id).toBe(other);
  expect(sent[1]?.body.levels).toMatchObject([{ location_id: other, min_qty: '4260' }]);
  expect(sent[2]?.body.location_id).toBe(other);
});

test('closing with something typed asks', async ({ page }) => {
  await openInventory(page);
  await openNew(page);
  await box(page).getByLabel('Unidad', { exact: true }).selectOption('caja');
  await page.keyboard.press('Escape');
  await expect(box(page).getByText('¿Salir sin guardar?')).toBeVisible();
  await box(page).getByRole('button', { name: 'Seguir aquí' }).click();
  await box(page).getByLabel('Unidad', { exact: true }).selectOption('kg');
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveCount(0);
});

for (const [width, height] of [
  [320, 640],
  [360, 740],
  [390, 844],
  [1180, 820],
] as const) {
  test(`fits ${String(width)} px and passes axe`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openInventory(page);
    await openNew(page);
    await fillBox(page);
    await box(page).getByLabel('Unidad', { exact: true }).selectOption('paquete');
    await box(page).getByLabel('Cantidad', { exact: true }).fill('');
    await writeNew(page, 'Proveedor', (await choices(page, 'Proveedor'))[1] ?? '');
    await writeNew(page, 'Almacén', '');
    await box(page).getByLabel('Nombre').fill('');
    await save(page);
    await animationsEnded(page);
    const out = await box(page).evaluate((panel) => {
      const body = panel.querySelector('.slide-panel-body') ?? panel;
      const { left, right } = body.getBoundingClientRect();
      return [...body.querySelectorAll('*')]
        .filter((e) => !(e instanceof HTMLOptionElement || e instanceof HTMLOptGroupElement))
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && (r.left < left - 1 || r.right > right + 1);
        })
        .map((e) => `${e.tagName}.${String(e.getAttribute('class'))}`);
    });
    expect(out).toEqual([]);
    const { violations } = await new AxeBuilder({ page }).include('.slide-panel').analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html ?? ''}`)).toEqual([]);
    const dir = process.env.TAMAL_SHOTS;
    if (dir !== undefined) {
      await page.screenshot({ path: `${dir}/${String(width)}-errores.png` });
    }
  });
}
