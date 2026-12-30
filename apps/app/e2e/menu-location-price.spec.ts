import { expect, type Page, test } from './scoped';
import { createDish, newDish, openDish, openMenu, said } from './menu-helpers';

/** TM-820: a dish's price can differ per location. The demo restaurant has one location and the
 * mock keeps one price per dish, so the test gives the app two locations and answers the dish's
 * per-location reads and writes itself, like the real API. Dish names are unique per run. */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const PLACES = [
  { id: '00000000-0000-4000-8000-0000000000f1', name: 'Centro' },
  { id: '00000000-0000-4000-8000-0000000000f2', name: 'Polanco' },
];

/** Two locations, and a dish whose price at a location is whatever was last written for it. */
async function twoLocations(page: Page) {
  const prices = new Map<string, number>();
  const patches: Record<string, unknown>[] = [];
  await page.route(
    (url) => url.pathname === '/v1/locations',
    async (route) => {
      try {
        const answer = await route.fetch();
        const list = (await answer.json()) as { items: Record<string, unknown>[] };
        const first = list.items[0] ?? {};
        list.items = PLACES.map((p) => ({ ...first, ...p }));
        await route.fulfill({ response: answer, json: list });
      } catch {
        // The app dropped this request (a reload started); nothing to answer.
      }
    },
  );
  await page.route(/\/v1\/menu\/items\/[0-9a-f-]{36}(\?.*)?$/, async (route) => {
    const request = route.request();
    const where = new URL(request.url()).searchParams.get('location_id');
    if (request.method() === 'GET' && where !== null) {
      try {
        const answer = await route.fetch();
        const item = (await answer.json()) as { id: string; price: number };
        await route.fulfill({
          response: answer,
          json: { ...item, price: prices.get(`${item.id}/${where}`) ?? item.price },
        });
      } catch {
        // The test ended (the page closed) while this read was in flight; nothing to answer.
      }
      return;
    }
    if (request.method() !== 'PATCH') return route.fallback();
    const body = request.postDataJSON() as { location_id?: string; price?: number };
    patches.push(body);
    if (body.location_id === undefined) return route.fallback();
    const answer = await route.fetch({ method: 'GET', postData: undefined });
    const item = (await answer.json()) as { id: string; price: number };
    if (body.price !== undefined) prices.set(`${item.id}/${body.location_id}`, body.price);
    await route.fulfill({
      response: answer,
      json: { ...item, price: body.price ?? item.price },
    });
  });
  return { prices, patches };
}

test('a dish gets its own price at one location, and the form says which', async ({ page }) => {
  const { patches } = await twoLocations(page);
  await openMenu(page);
  const name = unique('Taco');
  await newDish(page);
  // A new dish has no location to pick: its price is for every location.
  await expect(page.getByLabel('Precio para')).toHaveCount(0);
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill('40');
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await said(page, 'quedó en el menú.');

  const open = () => openDish(page, name);
  const price = page.getByLabel(/^Precio con IVA/);
  await open();
  const picker = page.getByLabel('Precio para');
  await expect(picker).toHaveValue('');
  await expect(page.getByText('El precio nuevo vale en todas las sucursales.')).toBeVisible();

  await picker.selectOption({ label: 'Polanco' });
  await expect(page.getByLabel('Precio con IVA en Polanco')).toHaveValue(/^40(\.00)?$/);
  await expect(
    page.getByText('Solo cambia el precio en Polanco. Las demás sucursales no cambian.'),
  ).toBeVisible();
  await price.fill('45');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await said(page, `“${name}” se guardó: $45.00 en Polanco.`);
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ price: 4500, location_id: PLACES[1]?.id });

  // Each location shows its own price when the dish is opened again.
  await open();
  await page.getByLabel('Precio para').selectOption({ label: 'Polanco' });
  await expect(page.getByLabel('Precio con IVA en Polanco')).toHaveValue(/^45(\.00)?$/);
  await page.getByLabel('Precio para').selectOption({ label: 'Centro' });
  await expect(page.getByLabel('Precio con IVA en Centro')).toHaveValue(/^40(\.00)?$/);

  // "Todas las sucursales" writes the price with no location, as before.
  await page.getByLabel('Precio para').selectOption({ label: 'Todas las sucursales' });
  await page.getByLabel('Precio con IVA', { exact: true }).fill('42');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await said(page, `“${name}” se guardó.`);
  expect(patches).toHaveLength(2);
  expect(patches[1]).toMatchObject({ price: 4200 });
  expect(Object.keys(patches[1] ?? {})).not.toContain('location_id');
});

test('a price that cannot be read for a location falls back to every location', async ({
  page,
}) => {
  await twoLocations(page);
  await openMenu(page);
  const name = unique('Sope');
  await newDish(page);
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill('30');
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await said(page, 'quedó en el menú.');
  await openDish(page, name);
  await page.route(/\/v1\/menu\/items\/[0-9a-f-]{36}\?location_id=/, (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'internal', message: 'x', message_es: 'Falló.' } }),
    }),
  );
  await page.getByLabel('Precio para').selectOption({ label: 'Polanco' });
  await expect(page.getByRole('alert')).toContainText('Falló.');
  await expect(page.getByLabel('Precio para')).toHaveValue('');
  await expect(page.getByLabel('Precio con IVA', { exact: true })).toHaveValue(/^30(\.00)?$/);
});

test('the price of one place and the mark of another go in two requests, in order', async ({
  page,
}) => {
  const { patches } = await twoLocations(page);
  await openMenu(page);
  const name = unique('Tlacoyo');
  await createDish(page, name, '25');
  await openDish(page, name);
  await page.getByLabel('Precio para').selectOption({ label: 'Polanco' });
  await page.getByLabel('Precio con IVA en Polanco').fill('27');
  await page.getByLabel('Sucursal', { exact: true }).selectOption({ label: 'Centro' });
  await page.getByRole('button', { name: 'Marcar como agotado' }).click();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await said(page, `“${name}” se guardó: $27.00 en Polanco.`);
  expect(patches).toHaveLength(2);
  expect(patches[0]).toMatchObject({ price: 2700, location_id: PLACES[1]?.id });
  expect(patches[0]).not.toHaveProperty('is_available');
  expect(patches[1]).toMatchObject({ is_available: false, location_id: PLACES[0]?.id });
  expect(patches[1]).not.toHaveProperty('price');
});

test('a mark that does not go in leaves the panel open, and only it is sent again', async ({
  page,
}) => {
  const { patches } = await twoLocations(page);
  await openMenu(page);
  const name = unique('Molote');
  await createDish(page, name, '25');
  await openDish(page, name);
  let failures = 1;
  await page.route(/\/v1\/menu\/items\/[0-9a-f-]{36}$/, async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (body === null || !('is_available' in body) || failures === 0) return route.fallback();
    failures -= 1;
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'internal', message: 'x', message_es: 'Falló.' } }),
    });
  });
  await page.getByLabel('Precio con IVA', { exact: true }).fill('26');
  await page.getByRole('button', { name: 'Marcar como agotado' }).click();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('alert')).toContainText('Falló.');
  await expect(page.getByRole('button', { name: 'Volver a vender' })).toBeVisible();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await said(page, `“${name}” quedó agotado.`);
  expect(patches.map((p) => Object.keys(p).filter((k) => /price|is_available/.test(k)))).toEqual([
    ['price'],
    ['is_available'],
  ]);
});

test('a sold-out conflict keeps the price of the picked location', async ({ page }) => {
  await twoLocations(page);
  await openMenu(page);
  const name = unique('Gordita');
  await newDish(page);
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill('28');
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await said(page, 'quedó en el menú.');
  await openDish(page, name);
  await page.getByLabel('Precio para').selectOption({ label: 'Polanco' });
  await expect(page.getByLabel('Precio con IVA en Polanco')).toHaveValue(/^28(\.00)?$/);
  // Someone raised the dish's price for every location (30) while Polanco still sells at 28,
  // and the sold-out tap is refused as stale.
  let open: () => void = () => undefined;
  const release = new Promise<void>((resolve) => {
    open = resolve;
  });
  await page.route(/\/v1\/menu\/items\/[0-9a-f-]{36}(\?.*)?$/, async (route) => {
    const request = route.request();
    const where = new URL(request.url()).searchParams.get('location_id');
    if (request.method() === 'PATCH') {
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'version_conflict', message: 'x', message_es: 'Cambió.' },
        }),
      });
    }
    if (request.method() !== 'GET' || where !== null) return route.fallback();
    const answer = await route.fetch();
    const item = (await answer.json()) as Record<string, unknown>;
    await release;
    await route.fulfill({ response: answer, json: { ...item, price: 3000 } });
  });
  await page.getByRole('button', { name: 'Marcar como agotado' }).click();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  // While the form reads the dish again, the place cannot be changed under it.
  await expect(page.getByLabel('Precio para')).toBeDisabled();
  open();
  await expect(page.getByText('Este platillo cambió desde que lo viste.')).toBeVisible();
  await expect(page.getByLabel('Precio para')).toBeEnabled();
  await expect(page.getByLabel('Precio con IVA en Polanco')).toHaveValue(/^28(\.00)?$/);
});

test('typing the price shown for every location again still writes it to all', async ({ page }) => {
  const { patches } = await twoLocations(page);
  await openMenu(page);
  const name = unique('Quesadilla');
  await newDish(page);
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill('35');
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await said(page, 'quedó en el menú.');
  await openDish(page, name);
  // Saved as it is, nothing is written; typed again, it goes to every location.
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(patches).toHaveLength(0);
  await page.getByLabel('Precio con IVA', { exact: true }).fill('35');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await said(page, `“${name}” se guardó.`);
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ price: 3500 });
  expect(Object.keys(patches[0] ?? {})).not.toContain('location_id');
});

test('after a conflict, the re-read price is not written to every location by itself', async ({
  page,
}) => {
  await twoLocations(page);
  await openMenu(page);
  const name = unique('Huarache');
  await newDish(page);
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill('35');
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await said(page, 'quedó en el menú.');
  await openDish(page, name);
  // Someone raised the price to 30 for everyone: the first save is refused as stale, and
  // the dish read again has the new price.
  const sent: unknown[] = [];
  await page.route(/\/v1\/menu\/items\/[0-9a-f-]{36}(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      sent.push(request.postDataJSON());
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'version_conflict', message: 'x', message_es: 'Cambió.' },
        }),
      });
    }
    if (request.method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    const item = (await answer.json()) as Record<string, unknown>;
    await route.fulfill({ response: answer, json: { ...item, price: 3000 } });
  });
  // The price shown for every location is typed again: it goes out with the first save.
  const field = page.getByLabel('Precio con IVA', { exact: true });
  const shown = await field.inputValue();
  await field.fill('1');
  await field.fill(shown);
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Este platillo cambió desde que lo viste.')).toBeVisible();
  expect(sent).toHaveLength(1);
  await expect(field).toHaveValue(/^30(\.00)?$/);
  // Saved again with nothing typed since: it writes nothing, not the re-read 30 to all.
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('alert')).toContainText('No cambiaste nada.');
  expect(sent).toHaveLength(1);
});

test('after a conflict, a price typed that differs from the one read is still written to all', async ({
  page,
}) => {
  await twoLocations(page);
  await openMenu(page);
  const name = unique('Pambazo');
  await newDish(page);
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill('35');
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await said(page, 'quedó en el menú.');
  await openDish(page, name);
  // The person types 40 for every location; meanwhile someone else made it 40 too, so the first
  // save is refused as stale and the dish read again already costs 40.
  const sent: Record<string, unknown>[] = [];
  await page.route(/\/v1\/menu\/items\/[0-9a-f-]{36}(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      sent.push(request.postDataJSON() as Record<string, unknown>);
      if (sent.length > 1) {
        try {
          const answer = await route.fetch({ method: 'GET', postData: undefined });
          const item = (await answer.json()) as Record<string, unknown>;
          await route.fulfill({ response: answer, json: { ...item, price: 4000 } });
        } catch {
          // The test ended while this answer was in flight; the request was already counted.
        }
        return;
      }
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'version_conflict', message: 'x', message_es: 'Cambió.' },
        }),
      });
    }
    if (request.method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    const item = (await answer.json()) as Record<string, unknown>;
    await route.fulfill({ response: answer, json: { ...item, price: 4000 } });
  });
  await page.getByLabel('Precio con IVA', { exact: true }).fill('40');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Este platillo cambió desde que lo viste.')).toBeVisible();
  // Saved again: the 40 typed still goes to every location, as the second location may differ.
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ price: 4000 });
  expect(Object.keys(sent[1] ?? {})).not.toContain('location_id');
});
