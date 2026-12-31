import { readFileSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './scoped';
import { animationsEnded, signInDemo, openPlace } from './shell-helpers';

/**
 * Compras (#202), against the mock API, which really reads the XML and remembers. The invented
 * invoice A-1042 has one line it knows (Cebolla blanca) and three to ask: a guess (Jitomate), one
 * it does not know (HASS) and one that is no ingredient (CLORO). A-1057 repeats those three.
 */
const xml = (folio: '1042' | '1057') =>
  readFileSync(new URL(`../../mock-api/tests/cfdi/factura_a_${folio}.xml`, import.meta.url));

const NO_ANSWER = 'No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.';
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const list = (page: Page) => page.getByRole('list', { name: 'Compras', exact: true });
const row = (page: Page, name: string) => list(page).getByRole('button', { name });
const sheet = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const card = (page: Page, text: string) =>
  page.locator('.buy-cards > li').filter({ hasText: text });

/** Compras is a tab of Agregar, over Inventario (TM-2070). */
async function openTab(page: Page, name = 'Compras'): Promise<void> {
  await click(page, 'Agregar');
  await page.getByRole('tab', { name, exact: true }).click();
}
async function openPurchasesTab(page: Page): Promise<void> {
  await openPlace(page, 'Inventario');
  await openTab(page);
}
async function openPurchases(page: Page, who: 'gerente' | 'dueño' = 'dueño'): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // axe reads a sheet that is still fading in
  await signInDemo(page, who);
  await openPurchasesTab(page);
  await expect(row(page, 'Carnes Selectas')).toBeVisible();
}
const upload = (page: Page, buffer: Buffer, name = 'factura.xml') =>
  page.getByTestId('invoice-file').last().setInputFiles({ name, mimeType: 'text/xml', buffer });

/** No sideways scroll, 44 px targets, axe; and a picture when `TAMAL_SHOTS` says where. */
async function look(page: Page, name: string): Promise<void> {
  await animationsEnded(page);
  const wide = await page.evaluate(() =>
    [
      ...document.querySelectorAll('html, .panel, .pos-sheet, .pos-sheet-body, .slide-panel-body'),
    ].some((e) => e.scrollWidth > e.clientWidth + 1),
  );
  expect(wide, name).toBe(false);
  const small = await page
    .locator('.inventory.purchasing')
    .first()
    .evaluate((e) =>
      [...e.querySelectorAll('button, input:not([hidden])')]
        .filter((b) => {
          const { height, width } = b.getBoundingClientRect();
          return width > 0 && height < 44;
        })
        .map((b) => b.outerHTML),
    );
  expect(small, name).toEqual([]);
  const { violations } = await new AxeBuilder({ page }).include('.purchasing').analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html ?? ''}`),
    name,
  ).toEqual([]);
  const dir = process.env.TAMAL_SHOTS;
  if (dir !== undefined) await page.screenshot({ path: `${dir}/${name}.png` });
}

/** Part of what came in is already thrown away: cancelling will leave less than nothing. */
async function wasteJitomate(page: Page): Promise<void> {
  const headers = { Authorization: 'Bearer mock-owner' };
  interface Named {
    id: string;
    name: string;
  }
  const read = async (path: string) =>
    ((await (await page.request.get(path, { headers })).json()) as { items: Named[] }).items;
  const [place] = await read('/v1/locations');
  const jitomate = (await read('/v1/ingredients?limit=200')).find((i) => i.name === 'Jitomate');
  const made = await page.request.post('/v1/inventory/waste', {
    headers,
    data: {
      location_id: place?.id,
      subject_kind: 'ingredient',
      subject_id: jitomate?.id,
      qty: '15',
      unit: 'kg',
      reason_code: 'expired',
    },
  });
  expect(made.ok()).toBe(true);
}

/** Answers the three doubtful lines of A-1042 and how it was paid. */
async function answerAll(page: Page): Promise<void> {
  await click(page, 'Sí, es Jitomate');
  // #1754: the answer moves the focus to the next question in the next frame. On a loaded run that
  // frame came between the press's focus and its Enter, and the Enter answered "Sí, es lo mismo"
  // of the twin card instead of picking the ingredient. The press waits for that frame first.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await card(page, 'HASS').getByRole('searchbox').fill('aguacate');
  await card(page, 'HASS').getByRole('searchbox').press('Enter');
  await page.getByLabel('¿Cuánto trae cada caja? kg').fill('9');
  await click(page, 'Listo');
  await click(page, 'No es insumo');
  await click(page, 'Sí, es gasto');
  await page.getByRole('radio', { name: 'Transferencia' }).check();
}
async function saveFirst(page: Page, thenOpens = true): Promise<void> {
  await upload(page, xml('1042'));
  await expect(page.getByRole('heading', { name: 'Factura A-1042' })).toBeFocused();
  await answerAll(page);
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  if (thenOpens) await openTab(page);
}

for (const [size, width, height] of [
  ['cel', 390, 844],
  ['lap', 1280, 800],
] as const) {
  test(`${size}: 3 doubtful lines, one an expense; saved, it adds up, then cancelled`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPurchases(page);
    await expect(row(page, 'Carnes Selectas')).toHaveText(/Escrita a mano.*1 dic.*\$2,220\.00/);
    await expect(list(page).getByRole('button')).toHaveCount(1); // the demo's draft is not one
    await look(page, `${size}-0lista`);

    await upload(page, xml('1042'));
    await expect(page.getByRole('heading', { name: 'Factura A-1042' })).toBeFocused();
    await expect(page.getByText('Verduras La Huerta, 1 dic')).toBeVisible();
    await expect(page.getByText('Falta aclarar 3 productos')).toBeVisible();
    await expect(page.getByText('10 kg a $24.00 por kg')).toBeVisible();
    await expect(page.getByText('20 kg a $31.00 por kg, antes $28.00')).toBeVisible();
    await expect(page.getByText('¿Cómo la pagaste?')).toHaveCount(0);
    await look(page, `${size}-1revisar`);

    // saving too soon goes to the first question
    await click(page, 'Guardar compra');
    await expect(page.getByText('Responde esta pregunta para guardar.')).toHaveCount(3);
    await expect(page.getByLabel('¿Cuánto trae cada caja? kg')).toBeFocused();
    await look(page, `${size}-2error`);

    await click(page, 'Sí, es Jitomate');
    const hass = card(page, 'HASS');
    await expect(hass.getByRole('searchbox')).toBeFocused();
    await expect(hass.getByRole('listitem')).toHaveCount(0); // waits for a letter
    await hass.getByRole('searchbox').fill('aguacate');
    await hass.getByRole('button', { name: 'Aguacate Hass' }).click();
    const holds = page.getByLabel('¿Cuánto trae cada caja? kg');
    await expect(holds).toBeFocused();
    await click(page, 'Listo');
    await expect(page.getByText('Escribe cuánto trae cada caja.')).toBeVisible();
    await holds.fill('9');
    await expect(page.getByText('9 kg a $89.00 por kg', { exact: true })).toBeVisible();
    await look(page, `${size}-3cuanto`);
    await holds.press('Enter');

    await click(page, 'No es insumo');
    await expect(page.getByRole('radio', { name: 'Insumos varios' })).toBeChecked();
    await expect(page.getByRole('radio', { name: 'Renta' })).toBeVisible();
    await look(page, `${size}-4gasto`);
    await click(page, 'Sí, es gasto');
    await expect(
      page.getByText('Se guarda como gasto de Insumos varios, $75.00 sin IVA'),
    ).toBeVisible();

    await expect(page.getByText('Falta elegir cómo la pagaste')).toBeVisible();
    await click(page, 'Guardar compra');
    await expect(page.getByText('Elige cómo la pagaste.')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Efectivo' })).toBeFocused();
    await page.getByRole('radio', { name: 'Transferencia' }).check();
    await expect(page.getByText('Todo aclarado')).toBeVisible();
    await look(page, `${size}-5listo`);
    await click(page, 'Guardar compra');

    await expect(page.getByText('Compra guardada')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Agregar', exact: true })).toBeFocused();
    await openTab(page);
    const mine = row(page, 'Verduras La Huerta');
    await expect(mine).toHaveText(/Factura A-1042.*1 dic.*\$1,748\.00/);
    await look(page, `${size}-6guardada`);
    await mine.click();
    const detail = sheet(page, 'Verduras La Huerta');
    await expect(detail.locator('dl')).toHaveText(
      /inventario ?\$1,661\.00.*Insumos varios ?\$75\.00.*IVA.*\$12\.00.*pagado ?\$1,748\.00/,
    );
    await expect(detail.getByText('Se guardó como gasto de Insumos varios')).toBeVisible();
    await look(page, `${size}-7detalle`);

    await wasteJitomate(page); // with the sheet open: the question reads it again
    await click(page, 'Cancelar compra');
    const ask = sheet(page, '¿Cancelar esta compra?');
    await expect(ask.getByRole('listitem')).toHaveText([
      'Lo que entró se resta de tu inventario.',
      'El costo de Jitomate regresa a $28.00 por kg.',
      'Se borra el gasto de Insumos varios por $75.00.',
      /^La compra se queda en la lista.*Puedes volver a subir su factura\.$/,
    ]);
    await expect(ask).toContainText(
      'Ya usaste parte de Jitomate. Vas a ver una cantidad negativa hasta que cuentes.',
    );
    await look(page, `${size}-8cancelar`);
    await click(page, 'Conservar compra');
    await expect(detail.getByRole('button', { name: 'Cancelar compra' })).toBeFocused();
    await click(page, 'Cancelar compra');
    await click(page, 'Sí, cancelar compra');
    await expect(page.getByText('Compra cancelada')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0);
    await expect(mine).toHaveText(/Cancelada/);
    await expect(mine.locator('s')).toHaveText('$1,748.00');
    await look(page, `${size}-9cancelada`);
    await mine.click();
    await expect(detail.getByText('Se borró el gasto de Insumos varios')).toBeVisible();
    await expect(detail.getByText('Total de la compra')).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Cancelar compra' })).toHaveCount(0);
    await look(page, `${size}-9detalle`);
  });
}

// A read still on its way when a test ends is not a failure.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('the second invoice remembers; the first one again says it is already there', async ({
  page,
}) => {
  await openPurchases(page);
  await saveFirst(page);
  await upload(page, xml('1057'));
  await expect(page.getByRole('heading', { name: 'Factura A-1057' })).toBeFocused();
  await expect(page.getByText('Todo aclarado')).toBeVisible();
  await expect(page.getByText('Por aclarar')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Transferencia' })).toBeChecked();
  await expect(page.getByText('30 kg a $31.00 por kg', { exact: true })).toBeVisible();

  // a known line can be changed; its question takes the focus
  await click(page, 'Cambiar HASS 1A CJ');
  await expect(page.getByLabel('¿Cuánto trae cada caja? kg')).toBeFocused();
  await page.getByLabel('¿Cuánto trae cada caja? kg').fill('10');
  await click(page, 'Listo');
  await expect(page.getByText('20 kg a $80.10 por kg, antes $89.00')).toBeVisible();
  await click(page, 'Guardar compra');
  await openTab(page);
  await expect(row(page, 'A-1057')).toBeVisible();

  await upload(page, xml('1042'));
  const box = sheet(page, 'Subir factura');
  await expect(box.getByText('Esta factura ya está registrada')).toBeVisible();
  await expect(box.getByText(/^La guardaste el .*, por \$1,748\.00\. No se guardó/)).toBeVisible();
  await look(page, 'lap-repetida');
  await click(page, 'Ver esa compra');
  await expect(sheet(page, 'Verduras La Huerta').getByText(/^Factura A-1042/)).toBeVisible();

  // the storeroom has what came in the two: 0.7 + 9 + 20 kg
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const avocado = page
    .getByRole('list', { name: 'Insumos', exact: true })
    .getByRole('button', { name: /^Aguacate/ });
  await expect(avocado).toContainText('29.7 kg');
  await avocado.click();
  await expect(sheet(page, 'Aguacate Hass')).toContainText('$80.10 por kg');
});

test('two lines with the same text are each asked, and notes of the server are read first', async ({
  page,
}) => {
  await openPurchases(page);
  const note = 'Contaste Jitomate después de la fecha de esta factura.';
  await page.route('**/v1/purchases/import/cfdi', async (route) => {
    const answer = await route.fetch();
    const json = (await answer.json()) as object;
    await route.fulfill({ response: answer, json: { ...json, warnings: [note] } });
  });
  const twice = xml('1042').toString().replace('HASS 1A CJ', 'JITOM SALAD 10K');
  await upload(page, Buffer.from(twice));
  await expect(page.getByText(note)).toBeVisible();
  await look(page, 'lap-aviso');
  await expect(card(page, 'JITOM')).toHaveCount(2);
  await page.getByRole('button', { name: 'Sí, es Jitomate' }).first().click();
  await expect(card(page, 'JITOM')).toHaveCount(1);
  await expect(page.getByLabel('¿Cuánto trae cada caja? kg')).toBeFocused();
  await expect(page.getByText('Falta aclarar 2 productos')).toBeVisible();
});

test('the cancel question reads the expenses as they are now', async ({ page }) => {
  await openPurchases(page);
  await saveFirst(page);
  type Told = { category_name: string; amount: number }[] | null;
  let expenses: Told = [{ category_name: 'Limpieza', amount: 9000 }];
  await page.route('**/v1/purchases/*', async (route) => {
    const answer = await route.fetch();
    const json = (await answer.json()) as { cancel: object };
    const cancel = { ...json.cancel, expenses };
    await route.fulfill({ response: answer, json: { ...json, cancel } });
  });
  await row(page, 'A-1042').click();
  await click(page, 'Cancelar compra');
  const ask = sheet(page, '¿Cancelar esta compra?');
  await expect(ask.getByText('Se borra el gasto de Limpieza por $90.00.')).toBeVisible();
  await click(page, 'Conservar compra');
  expenses = null; // who may not see them
  await click(page, 'Cancelar compra');
  await expect(ask.getByText('Se borran los gastos que guardó esta factura.')).toBeVisible();
  await click(page, 'Conservar compra');
  expenses = []; // deleted in Finanzas
  await click(page, 'Cancelar compra');
  await expect(ask.getByText(/en la lista como cancelada/)).toBeVisible();
  await expect(ask.getByText(/gasto/)).toHaveCount(0);
  await click(page, 'Conservar compra');
  const detail = sheet(page, 'Verduras La Huerta');
  await expect(detail.getByText('Su gasto ya no está en Finanzas')).toBeVisible();
  await expect(detail.getByText(/Se guardó como gasto/)).toHaveCount(0);
});

test('the cancel question says which stock does not change, as it was counted since', async ({
  page,
}) => {
  await openPurchases(page);
  await saveFirst(page);
  let stock_stays = ['Jitomate'];
  await page.route('**/v1/purchases/*', async (route) => {
    const answer = await route.fetch();
    const json = (await answer.json()) as { cancel: object };
    await route.fulfill({
      response: answer,
      json: { ...json, cancel: { ...json.cancel, stock_stays } },
    });
  });
  await row(page, 'A-1042').click();
  await click(page, 'Cancelar compra');
  const ask = sheet(page, '¿Cancelar esta compra?');
  await expect(ask.getByText(/se resta de tu inventario\. Jitomate no cambia/)).toBeVisible();
  await look(page, 'cancelar-contado');
  await click(page, 'Conservar compra');
  stock_stays = ['Aguacate Hass', 'Cebolla blanca', 'Jitomate'];
  await click(page, 'Cancelar compra');
  await expect(ask.getByText(/^Tu inventario no cambia porque lo contaste/)).toBeVisible();
  await expect(ask.getByText(/se resta de tu inventario/)).toHaveCount(0);
});

test('a review left open is not saved at the branch its invoice moved to', async ({ page }) => {
  await openPurchases(page);
  await upload(page, xml('1042'));
  await expect(page.getByRole('heading', { name: 'Factura A-1042' })).toBeFocused();
  await answerAll(page);
  const headers = { Authorization: 'Bearer mock-owner' };
  const file = { name: 'f.xml', mimeType: 'text/xml', buffer: xml('1042') };
  const again = await page.request.post('/v1/purchases/import/cfdi', {
    headers,
    multipart: { location_id: '01a00000-0000-7000-8000-000000000002', file },
  });
  expect(again.ok()).toBe(true);
  await click(page, 'Guardar compra');
  await expect(
    page.getByRole('alert').getByText(/se subió después en otra sucursal/),
  ).toBeVisible();
});

test('Deshacer of the notice takes the purchase back', async ({ page }) => {
  await openPurchases(page);
  await saveFirst(page, false); // the notice is of the page: a panel over it covers it
  await click(page, 'Deshacer');
  await expect(page.getByText('Compra deshecha')).toBeVisible();
  await openTab(page);
  await expect(row(page, 'Verduras La Huerta')).toHaveText(/Cancelada/);
});

test('another file says so, and the right one can be chosen there', async ({ page }) => {
  await openPurchases(page);
  await upload(page, Buffer.from('%PDF-1.7'), 'factura.pdf');
  const box = sheet(page, 'Subir factura');
  await expect(box.getByRole('alert')).toHaveText(
    'Ese archivo no es una factura XML. Pídele el XML a tu proveedor.',
  );
  await look(page, 'lap-malo');
  const chooser = page.waitForEvent('filechooser');
  await box.getByRole('button', { name: 'Elegir otro archivo' }).click();
  await (
    await chooser
  ).setFiles({ name: 'factura.xml', mimeType: 'text/xml', buffer: xml('1042') });
  await expect(page.getByRole('heading', { name: 'Factura A-1042' })).toBeFocused();
  await expect(box).toHaveCount(0);
});

test('a failure keeps the answers, a double tap saves once, and leaving asks', async ({ page }) => {
  await openPurchases(page);
  let fail = true;
  let calls = 0;
  await page.route('**/v1/purchases/*/confirm', async (route) => {
    calls += 1;
    if (fail) await route.abort();
    else {
      await new Promise((r) => setTimeout(r, 300));
      await route.continue();
    }
  });
  await upload(page, xml('1042'));
  await page.locator('.buy-back').click(); // nothing answered: nothing to ask
  await openTab(page);
  await upload(page, xml('1042'));
  await answerAll(page);
  await click(page, 'Guardar compra');
  await expect(page.getByText(NO_ANSWER)).toBeVisible();
  await expect(page.getByText('Todo aclarado')).toBeVisible();

  // another module and back: the answers are still there, and still cannot change
  await openPlace(page, 'Reportes');
  await openPlace(page, 'Inventario');
  await expect(page.getByRole('button', { name: /^Cambiar JITOM/ })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Factura A-1042' })).toBeVisible();
  await expect(page.getByText('Todo aclarado')).toBeVisible();
  await page.locator('.buy-back').click();
  await expect(sheet(page, '¿Salir sin guardar?')).toBeVisible();
  await click(page, 'Seguir aquí');

  fail = false;
  await page.getByRole('button', { name: 'Guardar compra' }).dblclick();
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(calls).toBe(2);
  await openTab(page);
  await upload(page, xml('1057'));
  await click(page, 'Cambiar CLORO LIQ 5L');
  await page.locator('.buy-back').click();
  await click(page, 'Salir sin guardar');
  await openTab(page);
  await expect(row(page, 'A-1057')).toHaveCount(0);
  await expect(row(page, 'A-1042')).toBeVisible();
});

test('a manager, who cannot save expenses, only leaves out what is no ingredient', async ({
  page,
}) => {
  await openPurchases(page, 'gerente');
  await upload(page, xml('1042'));
  await card(page, 'CLORO').getByRole('button', { name: 'No es insumo' }).click();
  await expect(page.getByText('No entra al inventario ni a tus gastos')).toBeVisible();
  await expect(page.getByText('¿Cómo la pagaste?')).toHaveCount(0);
});

test('no purchases yet, and a list that could not load', async ({ page }) => {
  let fail = true;
  await page.route('**/v1/purchases?*', (route) =>
    fail ? route.abort() : route.fulfill({ json: { items: [], next_cursor: null } }),
  );
  await page.emulateMedia({ reducedMotion: 'reduce' }); // one view at a time
  await signInDemo(page, 'dueño');
  await openPurchasesTab(page);
  await expect(page.getByText(/^No se pudo cargar\./)).toBeVisible();
  fail = false;
  await click(page, 'Intentar de nuevo');
  await expect(page.getByText('Todavía no hay compras')).toBeVisible();
  await look(page, 'lap-vacio');
});

test('goods typed by hand are in the list, and are found by what came', async ({ page }) => {
  await openPurchases(page);
  await page.getByRole('tab', { name: 'Sin pedido' }).click();
  const box = sheet(page, 'Agregar');
  await box.getByRole('searchbox').fill('limon');
  await box.getByRole('searchbox').press('Enter');
  await box.getByLabel('¿Cuánto llegó? kg').fill('3');
  await box.getByLabel('¿Cuánto pagaste?').fill('105');
  await box.getByRole('button', { name: 'Agregar al inventario' }).click();
  await expect(box).toHaveCount(0);
  await openTab(page);
  await expect(row(page, 'Limón')).toHaveText(/Escrita a mano.*Hoy.*\$105\.00/);
  await page.getByRole('searchbox', { name: 'Buscar compra' }).fill('limon');
  await expect(list(page).getByRole('button')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Buscar compra' }).fill('zzz');
  await expect(page.getByText('No hay resultados para “zzz”')).toBeVisible();
});

/** Goods typed by hand today (their day comes back), as "Llegó mercancía" saves them. */
async function typeJitomate(
  page: Page,
): Promise<{ day: string; id: string; place: string; ingredient: string }> {
  const headers = { Authorization: 'Bearer mock-owner' };
  const read = async (path: string) =>
    (
      (await (await page.request.get(path, { headers })).json()) as {
        items: { id: string; name: string }[];
      }
    ).items;
  const [place] = await read('/v1/locations');
  const ingredient =
    (await read('/v1/ingredients?limit=200')).find((i) => i.name === 'Jitomate')?.id ?? '';
  const made = await page.request.post('/v1/inventory/receipts', {
    headers,
    data: {
      location_id: place?.id,
      ingredient_id: ingredient,
      qty: '20',
      unit: 'kg',
      paid: 62000,
      includes_iva: false,
    },
  });
  expect(made.ok()).toBe(true);
  const { document_date, id } = (await made.json()) as { document_date: string; id: string };
  return { day: document_date, id, place: place?.id ?? '', ingredient };
}
const dated = (day: string) =>
  Buffer.from(xml('1042').toString().replace('Fecha="2026-12-01', `Fecha="${day}`));
const onHand = async (page: Page, { place, ingredient }: { place: string; ingredient: string }) => {
  const headers = { Authorization: 'Bearer mock-owner' };
  const answer = await page.request.get(`/v1/inventory/stock?location_id=${place}&limit=200`, {
    headers,
  });
  const { items } = (await answer.json()) as {
    items: { ingredient_id: string; on_hand: string }[];
  };
  return Number(items.find((i) => i.ingredient_id === ingredient)?.on_hand ?? 0);
};

test('what was typed by hand is asked, and the same goods come in once', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPurchases(page);
  const typed = await typeJitomate(page);
  const had = await onHand(page, typed);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await expect(page.getByText('¿Es lo mismo que ya anotaste a mano?')).toBeVisible();
  await expect(page.getByText('Hoy anotaste 20 kg de Jitomate por $620.00.')).toBeVisible();
  await expect(page.getByText('Falta aclarar 1 producto')).toBeVisible();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Responde esta pregunta para guardar.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sí, es lo mismo' })).toBeFocused();
  await look(page, 'mismo-1pregunta');
  await click(page, 'Sí, es lo mismo');
  await expect(page.getByText(/Se cancela lo que anotaste a mano/)).toBeVisible();
  // changing the line asks again
  await click(page, 'Cambiar JITOM SALAD 10K');
  await click(page, 'Listo');
  await click(page, 'Sí, es lo mismo');
  await look(page, 'mismo-2listo');

  // the answer is lost: saving again ends the same
  await page.route('**/v1/purchases/*/confirm', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
  await page.unrouteAll();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0);
  await openTab(page);
  await expect(row(page, 'Jitomate').filter({ hasText: 'Cancelada' })).toBeVisible();
  await expect(row(page, 'A-1042')).toBeVisible();
  expect(await onHand(page, typed)).toBe(had);
});

test('goods that came apart are added, and an invoice says so when typing them again', async ({
  page,
}) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  const had = await onHand(page, typed);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'No, llegó aparte');
  await expect(page.getByText(/Se suma a lo que anotaste a mano/)).toBeVisible();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  expect(await onHand(page, typed)).toBe(had + 20_000);

  await openTab(page, 'Sin pedido');
  const box = sheet(page, 'Agregar');
  await box.getByRole('searchbox').fill('jitomate');
  await box.getByRole('searchbox').press('Enter');
  await expect(box.getByText('Ya entraron 20 kg con una factura')).toBeVisible();
  await expect(box.getByText(/^Factura A-1042 de Verduras La Huerta, hoy\./)).toBeVisible();
  const dir = process.env.TAMAL_SHOTS;
  if (dir !== undefined) await page.screenshot({ path: `${dir}/mismo-4llego.png` });
});

test('goods counted since are said, as the invoice adds them to the count', async ({ page }) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  await page.route(`**/v1/purchases/${typed.id}`, async (route) => {
    const answer = await route.fetch();
    const json = (await answer.json()) as { cancel: object };
    const cancel = { ...json.cancel, stock_stays: ['Jitomate'] };
    await route.fulfill({ response: answer, json: { ...json, cancel } });
  });
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  await click(page, 'Guardar compra');
  await expect(page.getByText(/^Vuelve a contar Jitomate, porque la factura/)).toBeVisible();
  // cancelling something else does not take it away
  await openTab(page);
  await row(page, 'A-1042').click();
  await click(page, 'Cancelar compra');
  await click(page, 'Sí, cancelar compra');
  await expect(page.getByText('Compra cancelada')).toBeVisible();
  await expect(page.getByText(/^Vuelve a contar Jitomate, porque la factura/)).toBeVisible();
});

test('goods typed while the review is open are asked too', async ({ page }) => {
  await openPurchases(page);
  const first = await typeJitomate(page);
  await upload(page, dated(first.day));
  await answerAll(page);
  await click(page, 'No, llegó aparte');
  await typeJitomate(page);
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(/^Mientras revisabas/)).toBeVisible();
  await click(page, 'No, llegó aparte');
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  await openTab(page);
});

test('leaving while it is saved ends the same, and says nothing false', async ({ page }) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  const had = await onHand(page, typed);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  let release: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/v1/purchases/*/confirm', async (route) => {
    await wait;
    await route.continue();
  });
  await click(page, 'Guardar compra');
  await openPlace(page, 'Reportes');
  release();
  await expect(page.getByText('Compra guardada')).toBeVisible();
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1);
  expect(await onHand(page, typed)).toBe(had);
});

test('an invoice somebody else saved first does not take out what was typed', async ({ page }) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  const had = await onHand(page, typed);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  const headers = { Authorization: 'Bearer mock-owner' };
  await page.route('**/v1/purchases/*/confirm', async (route) => {
    const body = route.request().postDataJSON() as { lines: { line_id: string }[] };
    const left = body.lines.map((l) => ({ line_id: l.line_id }));
    await page.request.post(route.request().url(), { headers, data: { lines: left } });
    await route.continue();
  });
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(/ya se había guardado/)).toBeVisible();
  expect(await onHand(page, typed)).toBe(had);
});

const loseTheAnswer = (page: Page) =>
  page.route('**/v1/purchases/*/confirm', async (route) => {
    await route.fetch();
    await route.abort();
  });
async function countJitomate(page: Page, at: { place: string; ingredient: string }) {
  const lines = [{ ingredient_id: at.ingredient, entries: [{ qty: '30', unit: 'kg' }] }];
  const made = await page.request.post('/v1/inventory/quick-counts', {
    headers: { Authorization: 'Bearer mock-owner' },
    data: { location_id: at.place, lines },
  });
  expect(made.ok()).toBe(true);
}

test('coming back after a lost answer remembers what was the same', async ({ page }) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  await countJitomate(page, typed);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  await loseTheAnswer(page);
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
  await page.unrouteAll();
  await openPlace(page, 'Reportes');
  await openPlace(page, 'Inventario');
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  await expect(page.getByText(/^Vuelve a contar Jitomate/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0);
});

test('an answer changed after a failed save asks for no count', async ({ page }) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  await countJitomate(page, typed);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  // refused, not lost: what was answered can change
  await page.route('**/v1/purchases/*/confirm', (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'conflict', message: 'no', message_es: 'Otra vez.', details: null } },
    }),
  );
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText('Otra vez.')).toBeVisible();
  await page.unrouteAll();
  await click(page, 'Cambiar JITOM SALAD 10K');
  await click(page, 'Listo');
  await click(page, 'No, llegó aparte');
  await click(page, 'Guardar compra');
  await expect(page.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  await expect(page.getByText(/^Vuelve a contar/)).toHaveCount(0);
});

test('while an invoice is read, nothing takes it away (TM-2054)', async ({ page }) => {
  await openPurchases(page);
  let release: () => void = () => undefined;
  const wait = new Promise<void>((done) => (release = done));
  await page.route('**/v1/purchases/import/cfdi', async (route) => {
    await wait;
    await route.abort();
  });
  await upload(page, Buffer.from('<x/>'));
  const tab = page.getByRole('tab', { name: 'Pedidos', exact: true });
  await expect(tab).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(sheet(page, 'Agregar')).toBeVisible();
  release();
  await expect(tab).toBeEnabled();
});

/** Jitomate 20 kg and 10 kg of `other`, ordered and received today with no invoice. */
async function deliver(page: Page, other: string) {
  const headers = { Authorization: 'Bearer mock-owner' };
  const typed = await typeJitomate(page);
  await page.request.post(`/v1/purchases/${typed.id}/reverse`, { headers });
  const items = (
    (await (await page.request.get('/v1/ingredients?limit=200', { headers })).json()) as {
      items: { id: string; name: string }[];
    }
  ).items;
  const second = items.find((i) => i.name === other)?.id ?? '';
  const post = async (path: string, data: object) =>
    (await (await page.request.post(path, { headers, data })).json()) as {
      id: string;
      lines: { id: string }[];
    };
  const lines = [
    { ingredient_id: typed.ingredient, qty: '20', unit: 'kg' },
    { ingredient_id: second, qty: '10', unit: 'kg' },
  ];
  const order = await post('/v1/purchase-orders', { location_id: typed.place, lines });
  const { id: delivery } = await post(`/v1/purchase-orders/${order.id}/receipts`, {
    lines: order.lines.map((l, n) => ({
      line_id: l.id,
      qty: n === 0 ? '20' : '10',
      unit: 'kg',
      paid: n === 0 ? 62000 : 24000,
    })),
  });
  const pending = async () => {
    const answer = await page.request.get(`/v1/purchase-orders/${order.id}`, { headers });
    const now = (await answer.json()) as { lines: { pending_base: string }[] };
    return now.lines.map((l) => Number(l.pending_base));
  };
  return { ...typed, second: { place: typed.place, ingredient: second }, delivery, pending };
}

test('a delivery of several goods is asked once, and its invoice takes its place (TM-2070)', async ({
  page,
}) => {
  await openPurchases(page);
  const came = await deliver(page, 'Cebolla blanca');
  const had = [await onHand(page, came), await onHand(page, came.second)];
  await upload(page, dated(came.day));
  await answerAll(page);
  await expect(page.getByText('Falta aclarar 1 producto')).toBeVisible();
  await expect(page.getByText(/^Hoy anotaste .* y 1 insumo más por \$860\.00\.$/)).toBeVisible();
  await click(page, 'Sí, es lo mismo');
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect([await onHand(page, came), await onHand(page, came.second)]).toEqual(had);
});

const AUTH = { Authorization: 'Bearer mock-owner' };
const cost = async (page: Page, { ingredient }: { ingredient: string }) => {
  const answer = await page.request.get(`/v1/ingredients/${ingredient}`, { headers: AUTH });
  return Number(((await answer.json()) as { current_cost: string }).current_cost);
};

test('an invoice of a part of a delivery takes only that part (TM-2232)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPurchases(page);
  const came = await deliver(page, 'Piña');
  const had = [await onHand(page, came), await onHand(page, came.second)];
  const paid = await cost(page, came.second);
  await upload(page, dated(came.day));
  await answerAll(page);
  await expect(page.getByText(/^Hoy anotaste 20 kg de Jitomate y 1 insumo más por/)).toBeVisible();
  await click(page, 'Sí, es lo mismo');
  await expect(page.getByText(/anotaste a mano\. Piña se queda igual/)).toBeVisible();
  await expect(page.getByText('¿Es de este pedido?')).toHaveCount(0); // it already counts for it
  await expect(page.getByText('Todo aclarado')).toBeVisible();
  await look(page, 'parte-lista');
  await loseTheAnswer(page);
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
  await page.unrouteAll();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect([await onHand(page, came), await onHand(page, came.second)]).toEqual(had);
  expect(await cost(page, came.second)).toBe(paid);
  expect(await came.pending()).toEqual([0, 0]);
});

test('a delivery that another invoice took is not taken again (TM-2232)', async ({ page }) => {
  await openPurchases(page);
  const came = await deliver(page, 'Piña');
  const had = await onHand(page, came);
  await upload(page, dated(came.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  await page.route('**/v1/purchases/*/confirm', (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: {
          code: 'conflict',
          message: 'no',
          message_es: 'Está en otra factura.',
          details: null,
        },
      },
    }),
  );
  await page.request.post(`/v1/purchases/${came.delivery}/reverse`, { headers: AUTH });
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText('Está en otra factura.')).toBeVisible();
  await page.unrouteAll();
  await expect(page.getByText(/Se cancela lo que anotaste/)).toHaveCount(0);
  // it is not the same goods any more, and nobody has its order now
  await page.getByRole('radio', { name: 'Hoy: 20 kg de Jitomate' }).check();
  await click(page, 'Guardar compra');
  await expect(page.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  expect(await onHand(page, came)).toBe(had);
});

/** An order to who sends A-1042, to another or to nobody: `kilos` of Jitomate and 2 kg of Cebolla blanca, nothing received. */
async function orderOf1042(
  page: Page,
  kilos: string,
  who: 'its' | 'another' | null = 'its',
  more: [name: string, kilos: string][] = [],
) {
  const get = async <T>(path: string) =>
    ((await (await page.request.get(path, { headers: AUTH })).json()) as { items: T[] }).items;
  const post = async (path: string, data: object) => {
    const answer = await page.request.post(path, { headers: AUTH, data });
    expect(answer.ok(), await answer.text()).toBe(true);
    return (await answer.json()) as { id: string; created_at: string; lines: { id: string }[] };
  };
  const rfc = 'AAA010101AAA';
  const sellers = await get<{ id: string; name: string; rfc?: string }>('/v1/suppliers?limit=200');
  const seller =
    sellers.find((s) => (who === 'another' ? s.rfc !== rfc : s.rfc === rfc))?.id ??
    (await post('/v1/suppliers', { name: 'Verduras La Huerta', kind: 'cfdi', rfc })).id;
  const place = (await get<{ id: string }>('/v1/locations'))[0]?.id ?? '';
  const goods = await get<{ id: string; name: string }>('/v1/ingredients?limit=200');
  const idOf = (name: string) => goods.find((i) => i.name === name)?.id ?? '';
  const ingredient = idOf('Jitomate');
  const order = await post('/v1/purchase-orders', {
    location_id: place,
    supplier_id: who === null ? null : seller,
    lines: [
      { ingredient_id: ingredient, qty: kilos, unit: 'kg' },
      { ingredient_id: idOf('Cebolla blanca'), qty: '2', unit: 'kg' },
      ...more.map(([name, qty]) => ({ ingredient_id: idOf(name), qty, unit: 'kg' })),
    ],
  });
  const cancel = () => post(`/v1/purchase-orders/${order.id}/cancel`, {});
  const now = async () => {
    const answer = await page.request.get(`/v1/purchase-orders/${order.id}`, { headers: AUTH });
    const { status, lines } = (await answer.json()) as {
      status: string;
      lines: { received_base: string; pending_base: string }[];
    };
    return [status, Number(lines[0]?.received_base), Number(lines[0]?.pending_base)];
  };
  const receive = (qty: string) =>
    post(`/v1/purchase-orders/${order.id}/receipts`, {
      lines: [{ line_id: order.lines[0]?.id, qty, unit: 'kg', paid: 100 }],
    });
  const day = order.created_at.slice(0, 10);
  return { place, ingredient, now, receive, cancel, day };
}
const CHANGED = 'Mientras revisabas cambiaron tus pedidos. Revisa y guarda otra vez.';
const ASKED = 'Hoy: 25 kg de Jitomate, 2 kg de Cebolla blanca';
const came = (qty: string) => `Hoy: 25 kg de Jitomate (recibido ${qty}), 2 kg de Cebolla blanca`;

for (const [size, width, height] of [
  ['cel', 390, 844],
  ['chico', 320, 700],
  ['tablet', 1180, 820],
] as const) {
  test(`${size}: an invoice is a delivery of its order (TM-2232)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openPurchases(page);
    const order = await orderOf1042(page, '25');
    const had = await onHand(page, order);
    await upload(page, xml('1042'));
    await expect(page.getByRole('heading', { name: 'Factura A-1042' })).toBeFocused();
    await expect(page.getByText('¿Es de este pedido?')).toHaveCount(0); // not known yet what it is
    await answerAll(page);
    const asks = page.getByRole('radiogroup', { name: '¿Es de este pedido?' });
    await expect(asks.getByRole('radio')).toHaveCount(2);
    await expect(asks.locator(':checked')).toHaveCount(0);
    await expect(page.getByText('Falta elegir su pedido')).toBeVisible();
    await click(page, 'Guardar compra');
    await expect(page.getByText('Responde esta pregunta para guardar.')).toBeVisible();
    await expect(asks.getByRole('radio', { name: ASKED })).toBeFocused();
    await asks.scrollIntoViewIfNeeded();
    await look(page, `pedido-${size}-1pregunta`);
    await asks.getByRole('radio', { name: ASKED }).check();
    await expect(page.getByText('Todo aclarado')).toBeVisible();
    await look(page, `pedido-${size}-2elegido`);

    await loseTheAnswer(page);
    await click(page, 'Guardar compra');
    await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
    await page.unrouteAll();
    // also when the person comes back, and the order is not as it was offered
    await openPlace(page, 'Reportes');
    await openPlace(page, 'Inventario');
    await click(page, 'Guardar compra');
    await expect(page.getByText('Compra guardada')).toBeVisible();
    expect(await onHand(page, order)).toBe(had + 20_000);
    expect(await order.now()).toEqual(['pending', 20_000, 5_000]);
    await click(page, 'Deshacer');
    await expect(page.getByText('Compra deshecha')).toBeVisible();
    expect(await onHand(page, order)).toBe(had);
    expect(await order.now()).toEqual(['pending', 0, 25_000]);
  });
}

test('an invoice of no order leaves the order as it was (TM-2232)', async ({ page }) => {
  await openPurchases(page);
  const order = await orderOf1042(page, '25');
  const had = await onHand(page, order);
  await upload(page, xml('1042'));
  await answerAll(page);
  await page.getByRole('radio', { name: 'No es de un pedido' }).check();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await onHand(page, order)).toBe(had + 20_000);
  expect(await order.now()).toEqual(['pending', 0, 25_000]);
});

test('an order that changed while the invoice is reviewed is asked again (TM-2232)', async ({
  page,
}) => {
  await openPurchases(page);
  const order = await orderOf1042(page, '25');
  await upload(page, xml('1042'));
  await answerAll(page);
  await page.getByRole('radio', { name: ASKED }).check();
  await order.receive('1');
  const had = await onHand(page, order);
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(/se anotó a mano/)).toBeVisible();
  expect(await onHand(page, order)).toBe(had);
  await click(page, 'No, llegó aparte');
  await expect(page.getByRole('radio', { name: came('1 kg') })).not.toBeChecked();
  await page.getByRole('radio', { name: came('1 kg') }).check();

  // and in the instant between that reading and the save: the server refuses it
  await page.route('**/v1/purchases/*/confirm', async (route) => {
    await order.receive('2');
    await route.continue();
  });
  await click(page, 'Guardar compra');
  await expect(
    page.getByRole('alert').getByText('Este pedido cambió mientras revisabas.'),
  ).toBeVisible();
  await page.unrouteAll();
  expect(await onHand(page, order)).toBe(had + 2_000);
  await click(page, 'No, llegó aparte');
  await expect(page.getByText('Falta elegir su pedido')).toBeVisible();
  await page.getByRole('radio', { name: came('3 kg') }).check();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await order.now()).toEqual(['pending', 23_000, 2_000]);
});

for (const [size, width, height] of [
  ['cel', 390, 844],
  ['chico', 320, 700],
  ['tablet', 1180, 820],
] as const) {
  test(`${size}: what came of the order is asked whatever its day (TM-2232)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openPurchases(page);
    const order = await orderOf1042(page, '25');
    await order.receive('20');
    const had = await onHand(page, order);
    await upload(page, xml('1042')); // of December 1st: weeks before
    await answerAll(page);
    await expect(page.getByText('Hoy anotaste 20 kg de Jitomate por $1.00.')).toBeVisible();
    await expect(page.getByText('¿Es de este pedido?')).toHaveCount(0);
    await page.getByText('¿Es lo mismo que ya anotaste a mano?').scrollIntoViewIfNeeded();
    await look(page, `dos-${size}-1mismo`);
    await click(page, 'No, llegó aparte');
    await page.getByRole('radio', { name: 'No es de un pedido' }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('radio', { name: came('20 kg') })).toBeVisible();
    await look(page, `dos-${size}-2pedido`);
    await click(page, 'Cambiar JITOM SALAD 10K');
    await click(page, 'Listo');
    await click(page, 'Sí, es lo mismo');
    await expect(page.getByText('¿Es de este pedido?')).toHaveCount(0);
    await click(page, 'Guardar compra');
    await expect(page.getByText('Compra guardada')).toBeVisible();
    expect(await onHand(page, order)).toBe(had);
    expect(await order.now()).toEqual(['pending', 20_000, 5_000]);
  });
}

test('a delivery cancelled while its invoice is reviewed saves nothing (TM-2232)', async ({
  page,
}) => {
  await openPurchases(page);
  const order = await orderOf1042(page, '25');
  const { id } = await order.receive('20');
  await upload(page, xml('1042'));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  await page.request.post(`/v1/purchases/${id}/reverse`, { headers: AUTH });
  const had = await onHand(page, order);
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(/se canceló mientras revisabas/)).toBeVisible();
  expect(await onHand(page, order)).toBe(had);
  await expect(page.getByText('Falta elegir su pedido')).toBeVisible(); // nobody has it now
  await page.getByRole('radio', { name: ASKED }).check();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await order.now()).toEqual(['pending', 20_000, 5_000]);
});

test('an order that names no supplier is asked too, and what came of it (TM-2232)', async ({
  page,
}) => {
  await openPurchases(page);
  const order = await orderOf1042(page, '25', null);
  await order.receive('5');
  const had = await onHand(page, order);
  await upload(page, xml('1042'));
  await answerAll(page);
  await expect(page.getByText('Hoy anotaste 5 kg de Jitomate por $1.00.')).toBeVisible();
  await click(page, 'No, llegó aparte');
  const asks = page.getByRole('radiogroup', { name: '¿Es de este pedido?' });
  await expect(asks.locator(':checked')).toHaveCount(0);
  await asks.getByRole('radio', { name: came('5 kg') }).check();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await onHand(page, order)).toBe(had + 20_000);
  expect(await order.now()).toEqual(['received', 25_000, 0]);
});

test('a delivery of another supplier is not asked about (TM-2232)', async ({ page }) => {
  await openPurchases(page);
  const order = await orderOf1042(page, '20', 'another');
  await order.receive('20');
  const had = await onHand(page, order);
  await upload(page, dated(order.day));
  await answerAll(page);
  await expect(page.getByText('Todo aclarado')).toBeVisible();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await onHand(page, order)).toBe(had + 20_000);
  expect(await order.now()).toEqual(['pending', 20_000, 0]);
});

/** Saves, and the request does not arrive: it comes back, to be sent late. */
async function holdTheSave(page: Page) {
  let slow = { url: '', data: {} };
  await page.route('**/v1/purchases/*/confirm', (route) => {
    slow = { url: route.request().url(), data: route.request().postDataJSON() as object };
    return route.abort();
  });
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
  await page.unrouteAll();
  return slow;
}

test('a save that did not arrive is not said, nor sent, as it is not (TM-2232)', async ({
  page,
}) => {
  await openPurchases(page);
  const first = await typeJitomate(page);
  await page.request.post(`/v1/purchases/${first.id}/reverse`, { headers: AUTH });
  const had = await onHand(page, first);
  await upload(page, dated(first.day));
  await answerAll(page);
  const slow = await holdTheSave(page);
  await openPlace(page, 'Reportes');
  await typeJitomate(page); // somebody else
  await openPlace(page, 'Inventario');
  await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
  await expect(page.getByText('Se cancela lo que anotaste a mano')).toHaveCount(0);
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(/se anotó a mano/)).toBeVisible();
  expect(await onHand(page, first)).toBe(had + 20_000); // only what was typed
  await click(page, 'Sí, es lo mismo');

  // and the first one arrives now: nothing is added again, and it is said
  await page.request.post(slow.url, { headers: AUTH, data: slow.data });
  await click(page, 'Guardar compra');
  await expect(
    page.getByRole('alert').getByText(/lo que anotaste a mano sigue igual/),
  ).toBeVisible();
  expect(await onHand(page, first)).toBe(had + 40_000);
});

test('a save that did not arrive is saved once what was typed is answered (TM-2232)', async ({
  page,
}) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  const had = await onHand(page, typed);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  await page.route('**/v1/purchases/*/confirm', (route) => route.abort());
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
  await page.unrouteAll();
  await typeJitomate(page);
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(/se anotó a mano/)).toBeVisible();
  await click(page, 'Sí, es lo mismo');
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await onHand(page, typed)).toBe(had);
});

for (const reads of [true, false]) {
  test(`a late save and goods typed meanwhile are both said, ${reads ? 'read' : 'not read'} again (TM-2232)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPurchases(page);
    const first = await typeJitomate(page);
    await page.request.post(`/v1/purchases/${first.id}/reverse`, { headers: AUTH });
    const had = await onHand(page, first);
    await upload(page, dated(first.day));
    await answerAll(page);
    const slow = await holdTheSave(page);
    await openPlace(page, 'Reportes');
    await typeJitomate(page); // somebody else
    const late = await page.request.post(slow.url, { headers: AUTH, data: slow.data });
    expect(late.ok()).toBe(true);
    await openPlace(page, 'Inventario');
    await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
    if (!reads) await page.route('**/v1/purchases?*', (route) => route.abort());
    await click(page, 'Guardar compra');
    await expect(page.getByText('Compra guardada')).toBeVisible();
    expect(await onHand(page, first)).toBe(had + 40_000);
    const both = page.getByText(
      'Lo que se anotó a mano de Jitomate sigue igual, y la factura se sumó. Revísalo en Compras.',
    );
    if (!reads) {
      await expect(both).toHaveCount(0);
      return;
    }
    await expect(both).toBeVisible();
    await look(page, 'tarde-cel');
    await click(page, 'Entendido');
    await expect(both).toHaveCount(0);
  });
}

for (const retry of [false, true]) {
  test(`the order of a delivery reads differently, ${retry ? 'after no answer' : 'at once'} (TM-2232)`, async ({
    page,
  }) => {
    await openPurchases(page);
    const order = await orderOf1042(page, '25');
    const apart = await order.receive('1');
    await order.receive('20');
    await upload(page, xml('1042'));
    await answerAll(page);
    const asks = page.locator('.buy-ask');
    await expect(asks).toContainText('anotaste 20 kg de Jitomate'); // the newest first
    await click(page, 'Sí, es lo mismo');
    await expect(asks).toContainText('anotaste 1 kg de Jitomate');
    await click(page, 'No, llegó aparte');
    if (retry) await holdTheSave(page);
    await page.request.post(`/v1/purchases/${apart.id}/reverse`, { headers: AUTH });
    const had = await onHand(page, order);
    await click(page, 'Guardar compra');
    await expect(page.getByRole('alert').getByText(CHANGED)).toBeVisible();
    await expect(page.getByText('Todo aclarado')).toBeVisible();
    expect(await order.now()).toEqual(['pending', 20_000, 5_000]);
    await click(page, 'Guardar compra');
    await expect(page.getByText('Compra guardada')).toBeVisible();
    expect(await onHand(page, order)).toBe(had);
  });
}

test('a save that did not arrive can be changed though the rest does not load (TM-2232)', async ({
  page,
}) => {
  await openPurchases(page);
  await upload(page, xml('1042'));
  await answerAll(page);
  await holdTheSave(page);
  await page.route('**/v1/purchases?*', (route) => route.abort());
  await click(page, 'Guardar compra');
  await expect(page.getByRole('button', { name: 'Cambiar JITOM SALAD 10K' })).toBeEnabled();
  await page.unrouteAll();
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
});

test('what changes in the order of a delivery is not saved over (TM-2232)', async ({ page }) => {
  await openPurchases(page);
  const order = await orderOf1042(page, '25');
  await order.receive('20');
  await upload(page, xml('1042'));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  const had = await onHand(page, order);
  const alert = page.getByRole('alert');
  // in the instant of the save, somebody receives the rest
  await page.route('**/v1/purchases/*/confirm', async (route) => {
    await order.receive('1');
    await route.continue();
  });
  await click(page, 'Guardar compra');
  await expect(alert.getByText('Este pedido cambió mientras revisabas.')).toBeVisible();
  await page.unrouteAll();
  expect(await onHand(page, order)).toBe(had + 1_000);
  await click(page, 'Sí, es lo mismo');
  // and while it was open, somebody cancels it: it is said, there is nothing to answer
  await order.cancel();
  await click(page, 'Guardar compra');
  await expect(alert.getByText(CHANGED)).toBeVisible();
  await expect(page.getByText('Todo aclarado')).toBeVisible();
  expect(await onHand(page, order)).toBe(had + 1_000);
  await click(page, 'Guardar compra'); // the goods came before it was cancelled
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await onHand(page, order)).toBe(had);
});

test('with nothing left to answer, nobody is asked to answer (TM-2232)', async ({ page }) => {
  await openPurchases(page);
  const order = await orderOf1042(page, '25');
  const had = await onHand(page, order);
  await upload(page, xml('1042'));
  await answerAll(page);
  await page.getByRole('radio', { name: ASKED }).check();
  await order.cancel();
  await click(page, 'Guardar compra');
  await expect(page.getByRole('alert').getByText(CHANGED)).toBeVisible();
  await expect(page.getByText('¿Es de este pedido?')).toHaveCount(0);
  await expect(page.getByText('Todo aclarado')).toBeVisible();
  await look(page, 'sin-pregunta');
  await click(page, 'Guardar compra');
  await expect(page.getByText('Compra guardada')).toBeVisible();
  expect(await onHand(page, order)).toBe(had + 20_000);
});

test('another invoice takes what was typed, and there is nothing to answer (TM-2232)', async ({
  page,
}) => {
  await openPurchases(page);
  const typed = await typeJitomate(page);
  await upload(page, dated(typed.day));
  await answerAll(page);
  await click(page, 'Sí, es lo mismo');
  const other = dated(typed.day).toString().replace('5B8E1042', '5B8E9999');
  const read = await page.request.post('/v1/purchases/import/cfdi', {
    headers: AUTH,
    multipart: {
      location_id: typed.place,
      file: { name: 'b.xml', mimeType: 'text/xml', buffer: Buffer.from(other) },
    },
  });
  const { purchase } = (await read.json()) as { purchase: { id: string; lines: { id: string }[] } };
  const lines = purchase.lines.map((l, n) =>
    n === 1
      ? { line_id: l.id, ingredient_id: typed.ingredient, qty_per_unit: '10000' }
      : { line_id: l.id },
  );
  const taken = await page.request.post(`/v1/purchases/${purchase.id}/confirm`, {
    headers: AUTH,
    data: { lines, same_goods: [typed.id] },
  });
  expect(taken.ok(), await taken.text()).toBe(true);
  await click(page, 'Guardar compra');
  await expect(
    page.getByRole('alert').getByText(/ya está en otra factura .*Revisa y guarda otra vez\.$/),
  ).toBeVisible();
  await expect(page.getByText('Todo aclarado')).toBeVisible();
});

for (const [size, width, height] of [
  ['cel', 390, 844],
  ['chico', 320, 700],
  ['tablet', 1180, 820],
] as const) {
  test(`${size}: many orders are told apart, and the keyboard sees each (TM-2232)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openPurchases(page);
    for (const kilos of ['21', '22', '23']) await orderOf1042(page, kilos);
    await orderOf1042(page, '25');
    await orderOf1042(page, '25', 'its', [
      ['Piña', '40'],
      ['Limón', '3'],
    ]);
    await orderOf1042(page, '26');
    await page.waitForTimeout(1100); // these two only differ in the second
    await orderOf1042(page, '26');
    await upload(page, xml('1042'));
    await answerAll(page);
    const asks = page.getByRole('radiogroup', { name: '¿Es de este pedido?' });
    const names = await asks.locator('label').allTextContents();
    expect(new Set(names).size).toBe(8);
    expect(names).toContain(ASKED);
    expect(names.filter((x) => /^Hoy, \d\d:\d\d(:\d\d)?: 26 kg/.test(x))).toHaveLength(2);
    expect(names.some((x) => x.endsWith('. Además 40 kg de Piña, 3 kg de Limón'))).toBe(true);

    const seen = () =>
      page.evaluate(() => {
        const face = document.activeElement?.closest('label')?.getBoundingClientRect();
        const bar = document.querySelector('.inv-bottom')?.getBoundingClientRect();
        return face !== undefined && bar !== undefined && face.top >= 0 && face.bottom <= bar.top;
      });
    await click(page, 'Guardar compra');
    await expect(asks.getByRole('radio').first()).toBeFocused();
    expect(await seen()).toBe(true);
    for (let n = 0; n < 8; n += 1) {
      await page.keyboard.press('ArrowDown');
      await expect.poll(seen, { message: `order ${String(n)}` }).toBe(true);
      if (n === 4) await look(page, `iguales-${size}`);
    }
    // and with the notice of the bar, which makes it taller
    await page.keyboard.press('Space');
    await page.route('**/v1/purchases/*/confirm', (route) => route.abort());
    await click(page, 'Guardar compra');
    await expect(page.getByRole('alert').getByText(NO_ANSWER)).toBeVisible();
    const bar = await page.locator('.inv-bottom').boundingBox();
    expect(bar?.height).toBeLessThan(190);
  });
}

test('a cancel with no answer is not known, and the stock is read again (TM-2070)', async ({
  page,
}) => {
  await openPurchases(page);
  await saveFirst(page);
  const bought = list(page).getByRole('button', { name: /^verduras la huerta/i });
  await bought.click();
  await click(page, 'Cancelar compra');
  await page.route('**/v1/purchases/*/reverse', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.route(/\/v1\/purchases\/[^/]+$/, (route) => route.abort());
  await click(page, 'Sí, cancelar compra');
  const box = sheet(page, '¿Cancelar esta compra?');
  await expect(box.getByRole('alert').first()).toHaveText(
    'No sabemos si se canceló. Revisa tu conexión e intenta de nuevo.',
  );
  await page.unrouteAll();
  await click(page, 'Sí, cancelar compra');
  await expect(page.getByText('Compra cancelada').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bought).toContainText('Cancelada');
});
