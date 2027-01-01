import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright';
import type { Route } from '@playwright/test';
import { expect, type Page, test } from './scoped';
import { animationsEnded, openPlace, signInDemo } from './shell-helpers';

/**
 * Pedir and Agregar (#2070), against the mock API, which keeps orders as the real one does. "Aguacate
 * Hass" (700 g of 3 kg, up to 8) and "Piña" (below zero, up to 5 kg) are the two under their minimum.
 */
const BODEGA = 'Central de Abasto, Bodega 23';
const CARNES = 'Carnes Selectas del Bajío';
const NO_ANSWER = 'No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.';
/** An invoice the mock reads. */
const INVOICE = fileURLToPath(
  new URL('../../mock-api/tests/cfdi/factura_a_1042.xml', import.meta.url),
);
const NOT_CANCELLED = 'No sabemos si se canceló. Revisa tu conexión e intenta de nuevo.';
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const sheet = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const row = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Insumos', exact: true })
    .getByRole('button', { name: new RegExp(`^${name}`) });
const orders = (page: Page) => page.getByRole('list', { name: 'Pedidos', exact: true });
const order = (page: Page, name = BODEGA) =>
  orders(page).getByRole('button', { name: new RegExp(`^${name}`) });
const lines = (page: Page) => page.getByRole('list', { name: 'Insumos del pedido' });
const qty = (page: Page, name: string, unit = 'kg') =>
  page.getByLabel(`Cantidad de ${name}, en ${unit}`, { exact: true });
const paid = (page: Page, name: string) => page.getByLabel(`Pagaste por ${name}`, { exact: true });
const undone = (page: Page) => page.unrouteAll({ behavior: 'ignoreErrors' });

const headers = { Authorization: 'Bearer mock-owner' };
interface Thing {
  id: string;
  name: string;
  version: number;
  levels: { location_id: string }[];
}
const read = async (page: Page, path: string) =>
  ((await (await page.request.get(path, { headers })).json()) as { items: Thing[] }).items;
const find = async (page: Page, path: string, name: string): Promise<Thing> => {
  const found = (await read(page, path)).find((x) => x.name === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
};
/** Something else of the restaurant changes, by the API. */
async function patch(page: Page, name: string, data: object): Promise<void> {
  const { id, version } = await find(page, '/v1/ingredients?limit=200', name);
  const made = await page.request.patch(`/v1/ingredients/${id}`, {
    headers,
    data: { version, ...data },
  });
  expect(made.ok(), await made.text()).toBe(true);
}
/** Beef under its minimum: of another supplier. */
async function lackBeef(page: Page): Promise<void> {
  const { levels } = await find(page, '/v1/ingredients?limit=200', 'Bistec de res');
  await patch(page, 'Bistec de res', {
    levels: levels.map((l) => ({ ...l, min_qty: '900000', max_qty: '950000' })),
  });
}
/** The stock of each ingredient, as the server has it. */
async function onHand(page: Page): Promise<Record<string, string>> {
  const [place] = await read(page, '/v1/locations');
  const answer = await page.request.get(
    `/v1/inventory/stock?location_id=${place?.id ?? ''}&limit=200`,
    {
      headers,
    },
  );
  const { items } = (await answer.json()) as { items: { name: string; on_hand: string }[] };
  return Object.fromEntries(items.map((i) => [i.name, i.on_hand]));
}

async function openInventory(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signInDemo(page, 'dueño');
  await openPlace(page, 'Inventario');
  await expect(row(page, 'Aguacate Hass')).toBeVisible();
}
async function openAsk(page: Page): Promise<void> {
  await click(page, 'Pedir');
  await expect(sheet(page, 'Pedir').getByRole('group', { name: 'Proveedor' })).toBeVisible();
}
async function ask(page: Page): Promise<void> {
  await openAsk(page);
  await click(page, 'Hacer pedido');
  await expect(page.getByText(`Pedido guardado: ${BODEGA}`)).toBeVisible();
  await expect(sheet(page, 'Pedir')).toHaveCount(0);
}
async function openOrder(page: Page): Promise<void> {
  await click(page, 'Agregar');
  await order(page).click();
  await expect(sheet(page, BODEGA)).toBeVisible();
}

/** Every write that leaves the page. */
function writes(page: Page, what: RegExp): { key: string | undefined; body: string | null }[] {
  const sent: { key: string | undefined; body: string | null }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && what.test(r.url()))
      sent.push({ key: r.headers()['idempotency-key'], body: r.postData() });
  });
  return sent;
}
/** Stored, and nobody hears it: cut, or a proxy answers in its place. */
const lost = {
  cut: async (route: Route) => {
    await route.fetch();
    await route.abort();
  },
  proxy: async (route: Route) => {
    await route.fetch();
    await route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Not found</h1>' });
  },
};
const LISTS = /\/v1\/(ingredients|inventory\/stock|purchases|purchase-orders)\?/;

test.afterEach(({ page }) => undone(page));

test('C1: what is under its minimum is grouped by supplier, with the quantity written', async ({
  page,
}) => {
  await openInventory(page);
  await lackBeef(page);
  await openAsk(page);
  const pills = sheet(page, 'Pedir').getByRole('group', { name: 'Proveedor' });
  await expect(pills.getByRole('button').first()).toHaveText(BODEGA);
  await expect(pills.getByRole('button').nth(1)).toHaveText(CARNES);
  await expect(pills.getByRole('button').last()).toHaveText('Sin proveedor');
  await expect(lines(page).getByRole('listitem').first()).toContainText('Aguacate Hass');
  await expect(lines(page)).toContainText('Existencia 700 g, máximo 8 kg');
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('8'); // 7.3 kg missing, in whole kilos
  await expect(qty(page, 'Piña')).toHaveValue('5');
  await expect(qty(page, 'Limón')).toHaveValue(''); // of theirs too, and nothing is missing
  await pills.getByRole('button', { name: CARNES }).click();
  await expect(lines(page).getByRole('listitem').first()).toContainText('Bistec de res');
  await expect(qty(page, 'Bistec de res')).not.toHaveValue('');
  await expect(lines(page)).not.toContainText('Aguacate');
});

test('C2: an order moves no stock, is in Pedidos to come, and is not proposed again', async ({
  page,
}) => {
  await openInventory(page);
  const before = await onHand(page);
  const sent = writes(page, /\/v1\/purchase-orders$/);
  await openAsk(page);
  await qty(page, 'Aguacate Hass').fill('6.5');
  await qty(page, 'Piña').fill('');
  await click(page, 'Hacer pedido');
  await expect(page.getByText(`Pedido guardado: ${BODEGA}`)).toBeVisible();
  expect(JSON.parse(sent[0]?.body ?? '{}')).toMatchObject({ lines: [{ qty: '6.5', unit: 'kg' }] });
  expect(await onHand(page)).toEqual(before);
  await expect(row(page, 'Aguacate Hass')).toContainText('700 g');

  await click(page, 'Agregar');
  await expect(order(page)).toHaveText(/Hoy, 1 insumo.*Por recibir/);
  await page.keyboard.press('Escape');
  await openAsk(page);
  await expect(lines(page)).toContainText('por recibir 6.5 kg');
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('1'); // 0.8 kg still missing
});

test('C3: a part of an order comes in, the rest stays to come, and then it is received', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await expect(page.getByRole('button', { name: 'Pedidos', exact: true })).toBeFocused();
  await expect(lines(page)).toContainText('Pedido 8 kg');
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('8');
  await click(page, 'Agregar al inventario');
  await expect(page.getByText('Escribe cuánto pagaste.')).toHaveCount(2);
  await expect(paid(page, 'Aguacate Hass')).toBeFocused();
  await qty(page, 'Aguacate Hass').fill('3');
  await paid(page, 'Aguacate Hass').fill('270');
  await qty(page, 'Piña').fill(''); // it did not come
  await click(page, 'Agregar al inventario');
  await expect(page.getByText('Llegada guardada: 3 kg de Aguacate Hass')).toBeVisible();
  await expect(sheet(page, BODEGA)).toHaveCount(0);
  await expect(row(page, 'Aguacate Hass')).toContainText('3.7 kg');

  await openOrder(page);
  await expect(lines(page)).toContainText('Pedido 8 kg, recibido 3 kg');
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('5');
  await expect(qty(page, 'Piña')).toHaveValue('5');
  await paid(page, 'Aguacate Hass').fill('450');
  await paid(page, 'Piña').fill('0'); // a gift
  await click(page, 'Agregar al inventario');
  await expect(page.getByText('Llegada guardada: 2 insumos')).toBeVisible();
  await expect(row(page, 'Aguacate Hass')).toContainText('8.7 kg');
  await click(page, 'Agregar');
  await expect(order(page)).toHaveText(/Recibido/);
  await order(page).click();
  await expect(page.getByRole('button', { name: 'Agregar al inventario' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancelar pedido' })).toHaveCount(0);

  // undoing the last one makes it pending again
  await page.keyboard.press('Escape');
  await page
    .locator('[data-sonner-toast]')
    .filter({ hasText: '2 insumos' })
    .getByRole('button', { name: 'Deshacer' })
    .click();
  await expect(page.getByText('Llegada deshecha')).toBeVisible();
  await expect(row(page, 'Aguacate Hass')).toContainText('3.7 kg');
  await click(page, 'Agregar');
  await expect(order(page)).toHaveText(/Por recibir/);
});

test('C3: it is ordered and received by the box, and pieces of it can come', async ({ page }) => {
  await openInventory(page);
  await patch(page, 'Aguacate Hass', {
    purchase_units: [{ name: 'caja', qty_base: '9350', is_default: true }],
  });
  await openPlace(page, 'Reportes');
  await openPlace(page, 'Inventario');
  await openAsk(page);
  await expect(qty(page, 'Aguacate Hass', 'caja')).toHaveValue('1');
  await qty(page, 'Aguacate Hass', 'caja').fill('2');
  await click(page, 'Hacer pedido');
  await openOrder(page);
  await expect(lines(page)).toContainText('Pedido 2 cajas');
  await qty(page, 'Aguacate Hass', 'caja').fill('1');
  await paid(page, 'Aguacate Hass').fill('800');
  await qty(page, 'Piña').fill('');
  await click(page, 'Agregar al inventario');
  await expect(row(page, 'Aguacate Hass')).toContainText('10.05 kg');
  await openOrder(page);
  await expect(qty(page, 'Aguacate Hass', 'caja')).toHaveValue('1');
  await page.getByLabel('Unidad de Aguacate Hass').selectOption('kg');
  await qty(page, 'Aguacate Hass').fill('0.35');
  await paid(page, 'Aguacate Hass').fill('30');
  await qty(page, 'Piña').fill('');
  await click(page, 'Agregar al inventario');
  await expect(row(page, 'Aguacate Hass')).toContainText('10.4 kg');
});

test('C4: goods with no order go in, and the purchase is kept', async ({ page }) => {
  await openInventory(page);
  await click(page, 'Agregar');
  await page.getByRole('tab', { name: 'Sin pedido' }).click();
  const box = sheet(page, 'Agregar');
  await box.getByRole('searchbox').fill('aguacate');
  await box.getByRole('searchbox').press('Enter');
  await box.getByLabel('¿Cuánto llegó? kg').fill('2');
  await box.getByLabel('¿Cuánto pagaste?').fill('180');
  await click(page, 'Agregar al inventario');
  await expect(row(page, 'Aguacate Hass')).toContainText('2.7 kg');
  await click(page, 'Agregar');
  await page.getByRole('tab', { name: 'Compras' }).click();
  await expect(
    page.getByRole('list', { name: 'Compras', exact: true }).getByRole('button').first(),
  ).toHaveText(/Aguacate Hass.*Escrita a mano.*Hoy.*\$180\.00/);
});

test('C5: a double tap orders once and receives once', async ({ page }) => {
  await openInventory(page);
  const sent = writes(page, /\/v1\/purchase-orders/);
  await page.route('**/v1/purchase-orders**', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 300));
    await route.continue();
  });
  await openAsk(page);
  await page.getByRole('button', { name: 'Hacer pedido' }).dblclick();
  await expect(sheet(page, 'Pedir')).toHaveCount(0);
  await openOrder(page);
  await paid(page, 'Aguacate Hass').fill('700');
  await paid(page, 'Piña').fill('100');
  await page.getByRole('button', { name: 'Agregar al inventario' }).dblclick();
  await expect(row(page, 'Aguacate Hass')).toContainText('8.7 kg');
  expect(sent).toHaveLength(2);
  await click(page, 'Agregar');
  await expect(orders(page).getByRole('button')).toHaveCount(1);
});

for (const how of ['cut', 'proxy'] as const) {
  test(`C5: an answer lost (${how}) locks what was typed, and the retry is the same request`, async ({
    page,
  }) => {
    await openInventory(page);
    const sent = writes(page, /\/v1\/(purchase-orders|inventory\/receipts)/);
    const same = () => {
      expect(sent).toHaveLength(2);
      expect(sent[0]?.key).toBeTruthy();
      expect(sent[1]).toEqual(sent[0]);
      sent.length = 0;
    };
    // ordering
    await openAsk(page);
    await page.route('**/v1/purchase-orders', lost[how]);
    await click(page, 'Hacer pedido');
    await expect(sheet(page, 'Pedir').getByText(NO_ANSWER)).toBeVisible();
    await expect(qty(page, 'Aguacate Hass')).toBeDisabled();
    await expect(page.getByRole('button', { name: CARNES })).toBeDisabled();
    await undone(page);
    await click(page, 'Hacer pedido');
    await expect(sheet(page, 'Pedir')).toHaveCount(0);
    same();
    // receiving
    await openOrder(page);
    await expect(page.getByRole('button', { name: 'Cancelar pedido' })).toBeEnabled();
    await qty(page, 'Aguacate Hass').fill('2');
    await paid(page, 'Aguacate Hass').fill('178');
    await qty(page, 'Piña').fill('');
    await page.route('**/v1/purchase-orders/*/receipts', lost[how]);
    await click(page, 'Agregar al inventario');
    await expect(sheet(page, BODEGA).getByText(NO_ANSWER)).toBeVisible();
    await expect(page.getByText(/^Llegada guardada/)).toHaveCount(0);
    for (const held of [qty(page, 'Aguacate Hass'), paid(page, 'Aguacate Hass')])
      await expect(held).toBeDisabled();
    for (const name of ['Pedidos', 'Cancelar pedido'])
      await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
    await undone(page);
    await click(page, 'Agregar al inventario');
    await expect(row(page, 'Aguacate Hass')).toContainText('2.7 kg');
    same();
    // with no order
    await click(page, 'Agregar');
    await page.getByRole('tab', { name: 'Sin pedido' }).click();
    const box = sheet(page, 'Agregar');
    await box.getByRole('button', { name: /^Aguacate/ }).click();
    await box.getByLabel('¿Cuánto llegó? kg').fill('1');
    await box.getByLabel('¿Cuánto pagaste?').fill('89');
    await page.route('**/v1/inventory/receipts', lost[how]);
    await click(page, 'Agregar al inventario');
    await expect(box.getByText(NO_ANSWER)).toBeVisible();
    await expect(box.getByLabel('¿Cuánto llegó? kg')).toBeDisabled();
    await expect(page.getByRole('tab', { name: 'Compras' })).toBeDisabled();
    await undone(page);
    await click(page, 'Agregar al inventario');
    await expect(row(page, 'Aguacate Hass')).toContainText('3.7 kg');
    same();
  });
}

test('C5: with the lists down too, closing asks and what came shows when they are back', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await qty(page, 'Aguacate Hass').fill('2');
  await paid(page, 'Aguacate Hass').fill('178');
  await qty(page, 'Piña').fill('');
  await page.route('**/v1/purchase-orders/*/receipts', lost.cut);
  await page.route(LISTS, (route) => route.abort());
  await click(page, 'Agregar al inventario');
  await expect(page.getByText(NO_ANSWER)).toBeVisible();
  await page.keyboard.press('Escape');
  await click(page, 'Salir sin guardar');
  await expect(page.getByText(/^No se pudo cargar/)).toBeVisible();
  await undone(page);
  await click(page, 'Intentar de nuevo');
  await expect(row(page, 'Aguacate Hass')).toContainText('2.7 kg');
  await openOrder(page);
  await expect(lines(page)).toContainText('Pedido 8 kg, recibido 2 kg');
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('6');
});

test('another tablet received it first: nothing goes in twice, and it says so', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await paid(page, 'Aguacate Hass').fill('700');
  await paid(page, 'Piña').fill('100');
  await page.route('**/v1/purchase-orders/*/receipts', async (route) => {
    const data: unknown = route.request().postDataJSON();
    await page.request.post(route.request().url(), { headers, data });
    await route.continue();
  });
  await click(page, 'Agregar al inventario');
  await expect(page.getByRole('alert')).toContainText(/pedido/i);
  await expect(page.getByRole('button', { name: 'Agregar al inventario' })).toHaveCount(0);
  expect(Number((await onHand(page))['Aguacate Hass'])).toBe(8700);
});

test('typing in one supplier or order is kept while looking at another', async ({ page }) => {
  await openInventory(page);
  await lackBeef(page);
  await openAsk(page);
  await qty(page, 'Aguacate Hass').fill('4');
  await click(page, CARNES);
  await qty(page, 'Bistec de res').fill('10');
  await click(page, 'Hacer pedido');
  await expect(page.getByText(`Pedido guardado: ${CARNES}`)).toBeVisible();
  // the other one is not saved yet, so the panel stays; what was asked for is not proposed again
  await expect(qty(page, 'Bistec de res')).toHaveValue('');
  await click(page, BODEGA);
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('4');
  await click(page, 'Hacer pedido');
  await expect(sheet(page, 'Pedir')).toHaveCount(0);

  await openOrder(page);
  await paid(page, 'Aguacate Hass').fill('350');
  await click(page, 'Pedidos');
  await expect(order(page)).toBeFocused();
  await order(page, CARNES).click();
  await click(page, 'Pedidos');
  await order(page).click();
  await expect(paid(page, 'Aguacate Hass')).toHaveValue('350');
  await page.keyboard.press('Escape');
  await expect(page.getByText('¿Salir sin guardar?')).toBeVisible();
});

test('something else is added to an order, and an empty order cannot be saved', async ({
  page,
}) => {
  await openInventory(page);
  await openAsk(page);
  await click(page, 'Sin proveedor');
  await expect(page.getByRole('button', { name: 'Hacer pedido' })).toBeDisabled();
  await page.getByRole('searchbox', { name: 'Buscar insumo' }).last().fill('huevo');
  await page.getByRole('searchbox', { name: 'Buscar insumo' }).last().press('Enter');
  await qty(page, 'Huevo', 'pza').fill('30');
  await click(page, 'Hacer pedido');
  await click(page, 'Agregar');
  await expect(order(page, 'Sin proveedor')).toHaveText(/1 insumo/);
});

test('an order refused for its archived supplier leaves nothing chosen in its place', async ({
  page,
}) => {
  await openInventory(page);
  await openAsk(page);
  const { id } = await find(page, '/v1/suppliers', BODEGA);
  expect((await page.request.delete(`/v1/suppliers/${id}`, { headers })).ok()).toBe(true);
  await click(page, 'Hacer pedido');
  await expect(sheet(page, 'Pedir').getByRole('alert')).toContainText('está archivado');
  await expect(page.getByRole('button', { name: BODEGA })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Hacer pedido' })).toBeDisabled();
  await click(page, CARNES);
  await expect(sheet(page, 'Pedir').getByRole('alert')).toHaveCount(0);
});

test('a cancel that failed says nothing on another order', async ({ page }) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await page.route('**/v1/purchase-orders/*/cancel', (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'conflict', message: 'no', message_es: 'No se puede cancelar.' } },
    }),
  );
  await click(page, 'Cancelar pedido');
  await click(page, 'Sí, cancelar pedido');
  const box = sheet(page, '¿Cancelar este pedido?');
  await expect(box.getByRole('alert')).toBeVisible();
  await click(page, 'Conservar pedido');
  await click(page, 'Cancelar pedido');
  await expect(box.getByRole('alert')).toHaveCount(0);
});

test('saving one with another typed says so in the panel, and an invoice brings it back', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await paid(page, 'Aguacate Hass').fill('350');
  await click(page, 'Pedidos');
  await page.getByRole('tab', { name: 'Sin pedido' }).click();
  const box = sheet(page, 'Agregar');
  await box.getByRole('searchbox').fill('huevo');
  await box.getByRole('searchbox').press('Enter');
  await box.getByLabel('¿Cuánto llegó? pza').fill('30');
  await box.getByLabel('¿Cuánto pagaste?').fill('90');
  await click(page, 'Agregar al inventario');
  await expect(box.getByRole('status').filter({ hasText: 'Llegada guardada' })).toBeVisible();
  await page.getByRole('tab', { name: 'Compras' }).click();
  await expect(box.getByText('Llegada guardada')).toHaveCount(0);
  await page.getByTestId('invoice-file').setInputFiles(INVOICE);
  await expect(page.getByRole('heading', { name: /^Factura/ })).toBeVisible();
  await click(page, 'Insumos');
  await order(page).click();
  await expect(paid(page, 'Aguacate Hass')).toHaveValue('350');
});

interface Ordered {
  id: string;
  status: string;
  lines: { id: string; ingredient_id: string; pending_base: string }[];
}
async function ordersNow(page: Page): Promise<Ordered[]> {
  const [place] = await read(page, '/v1/locations');
  const path = `/v1/purchase-orders?location_id=${place?.id ?? ''}`;
  return (await read(page, path)) as unknown as Ordered[];
}
/** Another tablet receives 3 kg of the avocado that is on order. */
async function othersReceive(page: Page): Promise<void> {
  const [made] = await ordersNow(page);
  const { id } = await find(page, '/v1/ingredients?limit=200', 'Aguacate Hass');
  const line = made?.lines.find((l) => l.ingredient_id === id);
  const answer = await page.request.post(`/v1/purchase-orders/${made?.id ?? ''}/receipts`, {
    headers,
    data: { lines: [{ line_id: line?.id, qty: '3', unit: 'kg', paid: 27000 }] },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
}

test('a part received elsewhere while the order is open does not come in twice', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await othersReceive(page);
  await paid(page, 'Aguacate Hass').fill('712'); // of the 8 kg it proposed
  await qty(page, 'Piña').fill('4');
  await paid(page, 'Piña').fill('80');
  await click(page, 'Agregar al inventario');
  const box = sheet(page, BODEGA);
  await expect(box.getByRole('alert').filter({ hasText: 'Mientras tanto' })).toHaveText(
    'Mientras tanto llegó: 3 kg de Aguacate Hass. Escribe cuánto pagaste por el resto.',
  );
  expect((await onHand(page))['Aguacate Hass']).toBe('3700');
  await expect(lines(page)).toContainText('Pedido 8 kg, recibido 3 kg');
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('5'); // proposed, and nobody touched it
  await expect(paid(page, 'Aguacate Hass')).toHaveValue(''); // it was for other goods
  await expect(paid(page, 'Aguacate Hass')).toBeFocused();
  await expect(qty(page, 'Piña')).toHaveValue('4');
  await expect(paid(page, 'Piña')).toHaveValue('80');
  await click(page, 'Agregar al inventario');
  await expect(box.getByText('Escribe cuánto pagaste. Si fue gratis, escribe 0.')).toBeVisible();
  expect((await onHand(page))['Aguacate Hass']).toBe('3700');
  await paid(page, 'Aguacate Hass').fill('445');
  await click(page, 'Agregar al inventario');
  await expect(row(page, 'Aguacate Hass')).toContainText('8.7 kg');
});

test('the price of a quantity typed by hand stays when a part comes elsewhere', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await othersReceive(page);
  await qty(page, 'Aguacate Hass').fill('2');
  await paid(page, 'Aguacate Hass').fill('178');
  await qty(page, 'Piña').fill('');
  await click(page, 'Agregar al inventario');
  await expect(sheet(page, BODEGA).getByRole('alert')).toHaveText(
    'Mientras tanto llegó: 3 kg de Aguacate Hass.',
  );
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('2');
  await expect(paid(page, 'Aguacate Hass')).toHaveValue('178');
});

test('what somebody else ordered while Pedir is open is not ordered twice', async ({ page }) => {
  await openInventory(page);
  await openAsk(page);
  await qty(page, 'Piña').fill('4');
  const [place] = await read(page, '/v1/locations');
  const other = await page.request.post('/v1/purchase-orders', {
    headers,
    data: {
      location_id: place?.id,
      supplier_id: (await find(page, '/v1/suppliers', BODEGA)).id,
      lines: [
        {
          ingredient_id: (await find(page, '/v1/ingredients?limit=200', 'Aguacate Hass')).id,
          qty: '8',
          unit: 'kg',
        },
      ],
    },
  });
  expect(other.ok(), await other.text()).toBe(true);
  await click(page, 'Hacer pedido');
  await expect(sheet(page, 'Pedir').getByRole('alert')).toHaveText(
    'Mientras tanto se pidió: 8 kg de Aguacate Hass.',
  );
  expect(await ordersNow(page)).toHaveLength(1);
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('');
  await expect(qty(page, 'Piña')).toHaveValue('4');
  await click(page, 'Hacer pedido');
  await expect(sheet(page, 'Pedir')).toHaveCount(0);
  const made = await ordersNow(page);
  expect(made.map((o) => o.lines.length)).toEqual([1, 1]);
});

test('what was typed for an order is not lost while the orders load, or cannot', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await paid(page, 'Aguacate Hass').fill('350');
  await click(page, 'Pedidos');
  await page.getByRole('tab', { name: 'Compras' }).click();
  await page.getByTestId('invoice-file').setInputFiles(INVOICE);
  await expect(page.getByRole('heading', { name: /^Factura/ })).toBeVisible();
  await page.route(/\/v1\/purchase-orders\?/, (route) => route.abort());
  await click(page, 'Insumos');
  const box = sheet(page, 'Agregar');
  await expect(box.getByText(/^No se pudo cargar/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('¿Salir sin guardar?')).toBeVisible();
  await click(page, 'Seguir aquí');
  await page.getByRole('tab', { name: 'Sin pedido' }).click();
  await box.getByRole('searchbox').fill('huevo');
  await box.getByRole('searchbox').press('Enter');
  await box.getByLabel('¿Cuánto llegó? pza').fill('30');
  await box.getByLabel('¿Cuánto pagaste?').fill('90');
  await click(page, 'Agregar al inventario');
  await expect(box.getByRole('status').filter({ hasText: 'Llegada guardada' })).toBeVisible();
  await page.getByRole('tab', { name: 'Pedidos' }).click();
  const again = page.getByRole('button', { name: 'Intentar de nuevo', exact: true });
  await expect(again).toBeVisible();
  await undone(page); // only now: with the network back sooner, the orders can load by themselves
  await again.click();
  await order(page).click();
  await expect(paid(page, 'Aguacate Hass')).toHaveValue('350');
});

test('what was typed for a supplier archived meanwhile stays', async ({ page }) => {
  await openInventory(page);
  await openAsk(page);
  await qty(page, 'Aguacate Hass').fill('4');
  const { id } = await find(page, '/v1/suppliers', BODEGA);
  await page.request.delete(`/v1/suppliers/${id}`, { headers });
  await click(page, 'Hacer pedido');
  await expect(sheet(page, 'Pedir').getByRole('alert')).toContainText('está archivado');
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('4');
  await click(page, CARNES);
  await click(page, BODEGA);
  await expect(qty(page, 'Aguacate Hass')).toHaveValue('4');
  await page.keyboard.press('Escape');
  await expect(page.getByText('¿Salir sin guardar?')).toBeVisible();
});

for (const how of ['cut', 'proxy'] as const) {
  test(`a cancel with no answer (${how}) is not known, and nothing else can be done`, async ({
    page,
  }) => {
    await openInventory(page);
    await ask(page);
    await openOrder(page);
    await page.route('**/v1/purchase-orders/*/cancel', lost[how]);
    await page.route(LISTS, (route) => route.abort());
    await click(page, 'Cancelar pedido');
    await click(page, 'Sí, cancelar pedido');
    const box = sheet(page, '¿Cancelar este pedido?');
    await expect(box.getByRole('alert')).toHaveText(NOT_CANCELLED);
    await expect(page.getByRole('button', { name: 'Conservar pedido' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(sheet(page, BODEGA).getByText(NOT_CANCELLED)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Agregar al inventario' })).toBeDisabled();
    await expect(qty(page, 'Aguacate Hass')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByText('¿Salir sin guardar?')).toBeVisible();
    await click(page, 'Seguir aquí');
    await undone(page);
    await click(page, 'Cancelar pedido');
    await click(page, 'Sí, cancelar pedido');
    await expect(sheet(page, 'Agregar').getByText('Pedido cancelado')).toBeVisible();
    await expect(order(page)).toHaveText(/Cancelado/);
  });
}

test('a cancel with no answer shows as cancelled once the orders are read', async ({ page }) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await page.route('**/v1/purchase-orders/*/cancel', lost.cut);
  await click(page, 'Cancelar pedido');
  await click(page, 'Sí, cancelar pedido');
  await expect(sheet(page, '¿Cancelar este pedido?')).toHaveCount(0);
  await expect(sheet(page, BODEGA)).toContainText('Cancelado');
  await expect(sheet(page, BODEGA).getByText(NOT_CANCELLED)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a cancel that turned out cancelled does not ask again on another order', async ({ page }) => {
  await openInventory(page);
  await lackBeef(page);
  await ask(page);
  await click(page, 'Pedir');
  await click(page, CARNES);
  await click(page, 'Hacer pedido');
  await expect(sheet(page, 'Pedir')).toHaveCount(0);
  await openOrder(page);
  await page.route('**/v1/purchase-orders/*/cancel', lost.cut);
  await click(page, 'Cancelar pedido');
  await click(page, 'Sí, cancelar pedido');
  await expect(sheet(page, BODEGA)).toContainText('Cancelado');
  await click(page, 'Pedidos');
  await page.getByRole('button', { name: new RegExp(`^${CARNES}`) }).click();
  await expect(sheet(page, CARNES)).toContainText('Por recibir');
  await expect(sheet(page, '¿Cancelar este pedido?')).toHaveCount(0);
});

test('a Deshacer with no answer is not known: the stock is read again, and so is the next', async ({
  page,
}) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await qty(page, 'Aguacate Hass').fill('3');
  await paid(page, 'Aguacate Hass').fill('270');
  await qty(page, 'Piña').fill('');
  await click(page, 'Agregar al inventario');
  await expect(row(page, 'Aguacate Hass')).toContainText('3.7 kg');
  await page.route('**/v1/purchases/*/reverse', lost.cut);
  await page.route(LISTS, (route) => route.abort());
  await click(page, 'Deshacer');
  await expect(page.getByText(/^No sabemos si se deshizo/)).toBeVisible();
  await expect(page.getByText(/^No se pudo cargar/)).toBeVisible();
  await undone(page);
  await page
    .locator('[data-sonner-toast]')
    .filter({ hasText: 'No sabemos si se deshizo' })
    .getByRole('button', { name: 'Deshacer' })
    .click();
  await expect(page.getByText('Esa compra ya se canceló.')).toBeVisible();
  await expect(row(page, 'Aguacate Hass')).toContainText('700 g');
});

test('the notice says what the server kept when the box changed meanwhile', async ({ page }) => {
  await openInventory(page);
  const packs = (qty_base: string) => ({
    purchase_units: [{ name: 'caja', qty_base, is_default: true }],
  });
  await patch(page, 'Aguacate Hass', packs('5000'));
  await openPlace(page, 'Reportes');
  await openPlace(page, 'Inventario');
  await ask(page);
  await openOrder(page);
  await qty(page, 'Aguacate Hass', 'caja').fill('1');
  await paid(page, 'Aguacate Hass').fill('400');
  await qty(page, 'Piña').fill('');
  await patch(page, 'Aguacate Hass', packs('4000'));
  await click(page, 'Agregar al inventario');
  await expect(page.getByText('Llegada guardada: 4 kg de Aguacate Hass')).toBeVisible();
  await expect(row(page, 'Aguacate Hass')).toContainText('4.7 kg');
});

test('what was saved before is not said beside what fails now', async ({ page }) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await paid(page, 'Aguacate Hass').fill('350');
  await click(page, 'Pedidos');
  await page.getByRole('tab', { name: 'Sin pedido' }).click();
  const box = sheet(page, 'Agregar');
  const egg = async () => {
    await box.getByRole('searchbox').fill('huevo');
    await box.getByRole('searchbox').press('Enter');
    await box.getByLabel('¿Cuánto llegó? pza').fill('30');
    await box.getByLabel('¿Cuánto pagaste?').fill('90');
    await click(page, 'Agregar al inventario');
  };
  await egg();
  await expect(box.getByText('Llegada guardada')).toBeVisible();
  await page.route('**/v1/inventory/receipts', lost.cut);
  await egg();
  await expect(box.getByText(NO_ANSWER)).toBeVisible();
  await expect(box.getByText('Llegada guardada')).toHaveCount(0);
});

test('cancelling an order keeps what came', async ({ page }) => {
  await openInventory(page);
  await ask(page);
  await openOrder(page);
  await qty(page, 'Aguacate Hass').fill('1');
  await paid(page, 'Aguacate Hass').fill('89');
  await qty(page, 'Piña').fill('');
  await click(page, 'Agregar al inventario');
  await expect(row(page, 'Aguacate Hass')).toContainText('1.7 kg');
  await openOrder(page);
  await click(page, 'Cancelar pedido');
  await click(page, 'Conservar pedido');
  await click(page, 'Cancelar pedido');
  await click(page, 'Sí, cancelar pedido');
  await expect(page.getByText('Pedido cancelado')).toBeVisible();
  await expect(order(page)).toHaveText(/Cancelado/);
  await page.keyboard.press('Escape');
  await expect(row(page, 'Aguacate Hass')).toContainText('1.7 kg');
});

test('the message for the supplier says what is on screen', async ({ page }) => {
  // Firefox gives no clipboard permission: what the app copies is kept to be read back
  await page.addInitScript(() => {
    navigator.clipboard.writeText = (text) => {
      document.documentElement.dataset.copied = text;
      return Promise.resolve();
    };
  });
  await openInventory(page);
  await openAsk(page);
  await qty(page, 'Piña').fill('');
  await expect(page.getByText('Aproximado, sin IVA $712.00')).toBeVisible();
  await click(page, 'Compartir');
  await sheet(page, 'Compartir').getByRole('button', { name: 'Copiar texto' }).click();
  expect(await page.evaluate(() => document.documentElement.dataset.copied)).toBe(
    'Hola, te hago un pedido para Taquería El Güero:\n\n- 8 kg de Aguacate Hass\n\nGracias.',
  );
  await expect(page.getByText('Compartido hoy')).toBeVisible();
});

test('C7: who only reads purchases neither orders nor adds, and still sees them', async ({
  page,
}) => {
  await page.route('**/v1/me', async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as object;
    await route.fulfill({ response, json: { ...me, role: 'support' } });
  });
  await openInventory(page);
  const [place] = await read(page, '/v1/locations');
  const [avocado, bodega] = [
    await find(page, '/v1/ingredients?limit=200', 'Aguacate Hass'),
    await find(page, '/v1/suppliers', BODEGA),
  ];
  const made = await page.request.post('/v1/purchase-orders', {
    headers,
    data: {
      location_id: place?.id,
      supplier_id: bodega.id,
      lines: [{ ingredient_id: avocado.id, qty: '8', unit: 'kg' }],
    },
  });
  expect(made.ok()).toBe(true);
  await click(page, 'Compras');
  for (const name of ['Pedir', 'Agregar'])
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveText(['Pedidos', 'Compras']);
  await order(page).click();
  await expect(lines(page)).toContainText('Pedido 8 kg');
  await expect(lines(page).getByRole('textbox')).toHaveCount(0);
  for (const name of ['Agregar al inventario', 'Cancelar pedido'])
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  await click(page, 'Pedidos');
  await page.getByRole('tab', { name: 'Compras' }).click();
  await expect(page.getByRole('button', { name: 'Subir factura' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Compras', exact: true })).toContainText(CARNES);
});

for (const [width, height] of [
  [320, 640],
  [360, 800],
  [390, 844],
  [1180, 820],
] as const) {
  test(`fits ${String(width)} px, with 44 px targets, and passes axe`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    await openInventory(page);
    const look = async (name: string) => {
      await animationsEnded(page);
      const bad = await page.evaluate(() => {
        const box = document.querySelector('.slide-panel');
        const edge = box?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
        const wide = [...document.querySelectorAll('html, .slide-panel-body')].filter(
          (e) => e.scrollWidth > e.clientWidth + 1,
        );
        const seen = [
          ...document.querySelectorAll('.slide-panel :is(input, select, button, small, b)'),
        ].filter((e) => e.closest('.slide-tabs') === null);
        const out = seen.filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 1 && (r.right > edge.right + 1 || r.left < edge.left - 1);
        });
        const small = seen.filter((e) => {
          const r = e.getBoundingClientRect();
          if (!e.matches('button, select, input:not([type=checkbox], [hidden])')) return false;
          return r.width > 0 && r.height < 44;
        });
        return [...wide, ...out, ...small].map((e) => e.outerHTML.slice(0, 200));
      });
      expect(bad, name).toEqual([]);
      const { violations } = await new AxeBuilder({ page }).include('.inventory').analyze();
      expect(
        violations.map((v) => `${v.id}: ${v.nodes[0]?.html ?? ''}`),
        name,
      ).toEqual([]);
      const dir = process.env.TAMAL_SHOTS;
      if (dir !== undefined) await page.screenshot({ path: `${dir}/${String(width)}-${name}.png` });
    };
    await look('0-inventario');
    await openAsk(page);
    await look('1-pedir');
    await click(page, 'Hacer pedido');
    await click(page, 'Agregar');
    await look('2-pedidos');
    await order(page).click();
    await qty(page, 'Aguacate Hass').fill('3');
    await look('3-recibir');
    await click(page, 'Agregar al inventario');
    await look('4-falta');
    await paid(page, 'Aguacate Hass').fill('267');
    await qty(page, 'Piña').fill('');
    await click(page, 'Agregar al inventario');
    await openOrder(page);
    await look('5-recibido-en-parte');
    await click(page, 'Pedidos');
    await page.getByRole('tab', { name: 'Sin pedido' }).click();
    const find = page.getByRole('dialog').getByRole('searchbox');
    await find.fill('aguacate');
    await find.press('Enter');
    await look('6-sin-pedido');
    await page.getByRole('tab', { name: 'Compras' }).click();
    await look('7-compras');
  });
}
