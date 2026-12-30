import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import {
  carta,
  createDish,
  dishPanel,
  dishRow,
  fillDish,
  newDish,
  openDish,
  openMenu,
  said,
} from './menu-helpers';
import { makeDishes, OWNER } from './r6-helpers';
import { animationsEnded, SIZES } from './shell-helpers';

const readDish = async (page: Page, id: string): Promise<unknown> =>
  (await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER })).json();

/** The menu editor (#158) on the manager's side, against the mock. Names are unique per run:
 * the mock is shared by every browser's tests. */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

test.describe('the menu editor', () => {
  test('a dish with a name, a category and a price is in the menu in seconds', async ({ page }) => {
    await openMenu(page);
    const name = unique('Torta de prueba');
    const started = Date.now();
    const sent = page.waitForRequest(
      (r) => r.url().endsWith('/v1/menu/items') && r.method() === 'POST',
    );
    await createDish(page, name, '85.50');
    expect(Date.now() - started).toBeLessThan(30_000);
    // Integer centavos on the wire, never pesos or a float.
    expect((await sent).postDataJSON()).toMatchObject({ name, price: 8550 });
    await expect(dishRow(page, name)).toContainText('$85.50');
  });

  test('a create tried again after a failure carries the same idempotency key', async ({
    page,
  }) => {
    await openMenu(page);
    const keys: (string | undefined)[] = [];
    await page.route('**/v1/menu/items', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      keys.push(route.request().headers()['idempotency-key']);
      if (keys.length === 1) {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'internal', message: 'x', message_es: 'Algo falló.' },
          }),
        });
      }
      return route.continue();
    });
    const name = unique('Pozole');
    await newDish(page);
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('120');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await said(page, 'quedó en el menú.');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  test('a dish changed by someone else keeps what was typed and saves on the next try', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Enchilada');
    await createDish(page, name, '70');
    await openDish(page, name);
    const bodies: unknown[] = [];
    await page.route('**/v1/menu/items/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      bodies.push(route.request().postDataJSON());
      if (bodies.length > 1) return route.continue();
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'version_conflict', message: 'x', message_es: 'Cambió.' },
        }),
      });
    });
    await page.getByLabel('Precio con IVA').fill('75');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByRole('alert')).toContainText('Lo que escribiste se conservó');
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('75');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await said(page, `“${name}” se guardó.`);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ price: 7500 });
  });

  test('says what is missing before it asks the server', async ({ page }) => {
    await openMenu(page);
    await newDish(page);
    await page.getByLabel('Precio con IVA').fill('12.345');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.getByText('Escribe un nombre de hasta 120 letras.')).toBeVisible();
    await expect(page.getByText('Elige una categoría.')).toBeVisible();
    await expect(
      page.getByText('Escribe un precio en pesos, con hasta dos decimales.'),
    ).toBeVisible();
  });

  test('edits a price, then finds the dish by search and by category', async ({ page }) => {
    await openMenu(page);
    const name = unique('Gordita');
    await createDish(page, name, '40');
    await page.getByLabel('Buscar platillo').fill(name);
    await expect(carta(page).getByRole('listitem')).toHaveCount(1);
    await openDish(page, name);
    await page.getByLabel('Precio con IVA').fill('45');
    const sent = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    expect((await sent).postDataJSON()).toMatchObject({ price: 4500, version: 1 });
    await said(page, `“${name}” se guardó.`);
    await expect(dishRow(page, name)).toContainText('$45.00');
    await page.getByLabel('Buscar platillo').fill('zzzz-no-existe');
    await expect(page.getByText('Ningún platillo coincide con lo que buscas.')).toBeVisible();
  });

  test('duplicates a dish: a new one opens with its data and the original does not change (C2)', async ({
    page,
  }) => {
    const [name] = [unique('Sope')];
    const [id = ''] = await makeDishes(page, [name], {
      description: 'Con frijoles',
      allergens: ['milk'],
      sku: `SKU-${unique('x').slice(-5)}`,
      short_name: 'Sope cocina',
      sold_by_weight: true,
      min_weight_kg: '0.1',
      sort_order: 7,
      tax_rate: '0.08',
    });
    await page.request.patch(`/v1/menu/items/${id}`, {
      headers: OWNER,
      data: { is_available: false },
    });
    const before = await readDish(page, id);
    await openMenu(page);
    await openDish(page, name);
    const posts: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/v1/menu/items')) {
        posts.push(r.postDataJSON() as Record<string, unknown>);
      }
    });
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(dishPanel(page).getByRole('heading', { name: 'Nuevo platillo' })).toBeVisible();
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(`${name} (copia)`);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('45.00');
    await expect(page.getByLabel('Qué lleva')).toHaveValue('Con frijoles');
    await expect(page.getByLabel('Leche')).toBeChecked();
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0.08');
    // Nothing is made until it is saved.
    expect(posts).toHaveLength(0);
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await said(page, `“${name} (copia)” quedó en el menú.`);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      name: `${name} (copia)`,
      price: 4500,
      sold_by_weight: true,
      min_weight_kg: '0.1',
      sort_order: 7,
    });
    // What is that one dish's stays with it.
    for (const own of ['id', 'sku', 'short_name', 'is_available', 'sold_out', 'version']) {
      expect(posts[0]).not.toHaveProperty(own);
    }
    await expect(dishRow(page, `${name} (copia)`)).toContainText('$45.00');
    await expect(dishRow(page, `${name} (copia)`)).not.toContainText('Agotado');
    expect(await readDish(page, id)).toEqual(before);
  });

  test('a copy of a dish with a rate of its own shows it', async ({ page }) => {
    const name = unique('Tepache');
    await makeDishes(page, [name], { tax_rate: '0.11' });
    await openMenu(page);
    await openDish(page, name);
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0.11');
  });

  test('a dish with something typed is saved before it is duplicated', async ({ page }) => {
    await openMenu(page);
    const name = unique('Tostada');
    await createDish(page, name, '30');
    await openDish(page, name);
    await page.getByLabel('Precio con IVA').fill('35');
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(page.getByRole('alert')).toContainText('Guarda tus cambios antes de duplicar.');
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('35');
  });

  test('a repeated name or an empty price is said in its field, and nothing typed is lost (C3)', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Elote Ñandú');
    await createDish(page, name, '30');
    await newDish(page);
    await fillDish(page, name.toUpperCase().replace('Ú', 'U'), '');
    await page.getByLabel('Qué lleva').fill('Mayonesa y queso');
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/v1/menu/items')) posts += 1;
    });
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    const field = page.getByLabel('Nombre', { exact: true });
    await expect(field).toHaveAccessibleDescription('Ya existe un platillo con ese nombre.');
    await expect(field).toBeFocused();
    await expect(page.getByLabel('Precio con IVA')).toHaveAccessibleDescription(
      'Escribe un precio en pesos, con hasta dos decimales.',
    );
    await expect(page.getByLabel('Qué lleva')).toHaveValue('Mayonesa y queso');
    expect(posts).toBe(0);
    // Closing asks before it loses it.
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await page.getByRole('button', { name: 'Seguir aquí' }).click();
    await expect(page.getByLabel('Qué lleva')).toHaveValue('Mayonesa y queso');
  });

  test('the page is not reloaded and stays where it was after a save (C1)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    const name = unique('Zzz último');
    const [id = ''] = await makeDishes(page, [name], { sort_order: 9999 });
    // The mock's menu is every test's: another one's dish that comes or goes above moves the point.
    const first = new Map<string, { id: string }[]>();
    await page.route(
      (url) => url.pathname === '/v1/menu/items',
      async (route) => {
        const answer = await route.fetch();
        const list = (await answer.json()) as { items: { id: string }[] };
        const kept = first.get(route.request().url()) ?? list.items;
        first.set(route.request().url(), kept);
        const now = list.items.find((d) => d.id === id);
        await route.fulfill({
          response: answer,
          json: { ...list, items: kept.map((d) => (d.id === id && now !== undefined ? now : d)) },
        });
      },
    );
    await openMenu(page);
    await dishRow(page, name).scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      (window as unknown as { kept: boolean }).kept = true;
    });
    /** How far the page is scrolled, whichever element scrolls. */
    const at = () =>
      dishRow(page, name).evaluate((row) => {
        for (let e = row.parentElement; e !== null; e = e.parentElement) {
          if (e.scrollTop > 0) return Math.round(e.scrollTop);
        }
        return 0;
      });
    await openDish(page, name);
    const before = await at();
    expect(before).toBeGreaterThan(0);
    await page.getByLabel('Precio con IVA').fill('46');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await said(page, `“${name}” se guardó.`);
    await expect(dishRow(page, name)).toContainText('$46.00');
    await animationsEnded(page);
    expect(await at()).toBe(before);
    await expect(dishRow(page, name)).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  });

  test('archives a dish only after asking', async ({ page }) => {
    await openMenu(page);
    const name = unique('Quesadilla');
    await createDish(page, name, '55');
    await openDish(page, name);
    await page.getByRole('button', { name: 'Archivar' }).click();
    await expect(page.getByText(`¿Archivar “${name}”?`)).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('button', { name: 'Archivar' })).toBeFocused();
    await page.getByRole('button', { name: 'Archivar' }).click();
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await said(page, `“${name}” se archivó.`);
    await expect(dishRow(page, name)).toHaveCount(0);
  });

  test('makes a new category from the form', async ({ page }) => {
    await openMenu(page);
    const category = unique('Postres');
    await newDish(page);
    await page.getByLabel('Nombre', { exact: true }).fill(unique('Flan'));
    await page
      .getByLabel('Categoría', { exact: true })
      .selectOption({ label: '＋ Nueva categoría' });
    await page.getByLabel('Nombre de la categoría nueva').fill(category);
    await page.getByLabel('Precio con IVA').fill('60');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await said(page, 'quedó en el menú.');
    await expect(page.getByLabel('Filtrar por categoría')).toContainText(category);
  });

  test('a dish gets a station and a tax rate on create, then both change on edit (#158)', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Refresco');
    await newDish(page);
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('30');
    await page.getByLabel('IVA', { exact: true }).selectOption({ label: 'IVA 8 %' });
    await page.getByLabel('Estación', { exact: true }).selectOption({ label: 'Barra' });
    const created = page.waitForRequest(
      (r) => r.url().endsWith('/v1/menu/items') && r.method() === 'POST',
    );
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    const sent = (await created).postDataJSON() as { tax_rate?: string; station_id?: string };
    // The rate travels as a decimal string, never a number.
    expect(sent.tax_rate).toBe('0.08');
    expect(typeof sent.station_id).toBe('string');
    // No location: the dish is sold at every location, now and at any one opened later.
    expect(Object.keys(sent)).not.toContain('location_id');
    await said(page, `“${name}” quedó en el menú.`);

    await openDish(page, name);
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0.08');
    await expect(page.getByLabel('Estación', { exact: true })).toContainText('Barra');
    await page.getByLabel('IVA', { exact: true }).selectOption({ label: 'Sin IVA (0 %)' });
    await page
      .getByLabel('Estación', { exact: true })
      .selectOption({ label: 'Ninguna: no se imprime' });
    const patched = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    expect((await patched).postDataJSON()).toMatchObject({
      tax_rate: '0',
      station_id: null,
      location_id: expect.any(String),
      version: 1,
    });
    await said(page, `“${name}” se guardó.`);
    await openDish(page, name);
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0');
    await expect(page.getByLabel('Estación', { exact: true })).toHaveValue('');
  });

  test('"Como el restaurante" puts a dish back on the restaurant rate (#158)', async ({ page }) => {
    await openMenu(page);
    const name = unique('Café');
    await newDish(page);
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('35');
    await page.getByLabel('IVA', { exact: true }).selectOption({ label: 'Sin IVA (0 %)' });
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await said(page, 'quedó en el menú.');
    await openDish(page, name);
    await page.getByLabel('IVA', { exact: true }).selectOption({ label: 'Como el restaurante' });
    // The save answers late (a slow Firefox run, #780): the form closes only then.
    await page.route(
      (url) => url.pathname.startsWith('/v1/menu/items/'),
      async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return route.continue();
      },
    );
    const patched = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    expect((await patched).postDataJSON()).toMatchObject({ tax_rate: null });
    // Open the row only once the save is done: the form closes when the answer arrives.
    await said(page, `“${name}” se guardó.`);
    await openDish(page, name);
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0.16');
  });

  test('a dish opened right after a save shows what was saved, before the list reloads (#753)', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Atole');
    await createDish(page, name, '20');
    await openDish(page, name);
    await page.getByLabel('IVA', { exact: true }).selectOption({ label: 'Sin IVA (0 %)' });
    // The list takes its time to come back: what the row shows meanwhile must be the saved dish.
    let held = 0;
    await page.route(
      (url) => url.pathname === '/v1/menu/items',
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        held += 1;
        await new Promise((resolve) => setTimeout(resolve, 3000));
        return route.continue();
      },
    );
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await said(page, `“${name}” se guardó.`);
    // No search here: it is a list reload too, so it would wait out the held one and the row
    // would then hold server data, not what the save left before the reload (#753).
    await dishRow(page, name).click();
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0');
    // The reload was really held while the row was open.
    expect(held).toBeGreaterThan(0);
  });

  test('while it saves the panel cannot be closed nor typed in (#783)', async ({ page }) => {
    await openMenu(page);
    const name = unique('Sope');
    await createDish(page, name, '30');
    await openDish(page, name);
    await page.getByLabel('Precio con IVA').fill('31');
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname.startsWith('/v1/menu/items/'),
      async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        await gate;
        return route.continue();
      },
    );
    const patched = page.waitForRequest((r) => r.method() === 'PATCH');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await patched;
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await expect(dishPanel(page)).toBeVisible();
    await expect(dishPanel(page).locator('form')).toHaveAttribute('inert', '');
    release();
    await said(page, `“${name}” se guardó.`);
    await expect(dishPanel(page)).toHaveCount(0);
    await expect(dishRow(page, name)).toContainText('$31.00');
  });

  test('a new, copied or archived dish shows in the list before the list reloads (#782)', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Gordita');
    // The list takes its time to come back: the rows must already tell what was just done.
    let held = 0;
    await page.route(
      (url) => url.pathname === '/v1/menu/items',
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        held += 1;
        await new Promise((resolve) => setTimeout(resolve, 12_000));
        return route.continue();
      },
    );
    // Well inside the hold, and long enough for a slow save answer (CI): the rows must not wait
    // for the reload.
    const quick = { timeout: 8000 };
    await newDish(page);
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('45');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(dishRow(page, name)).toContainText('$45.00', quick);
    // No search here: it reloads the list, and this test holds every reload on purpose, so the
    // list cannot move under this click either.
    await dishRow(page, name).click();
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(dishRow(page, `${name} (copia)`)).toContainText('$45.00', quick);
    await dishRow(page, `${name} (copia)`).click();
    await page.getByRole('button', { name: 'Archivar' }).click();
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(dishRow(page, `${name} (copia)`)).toHaveCount(0, quick);
    expect(held).toBeGreaterThan(0);
  });

  for (const size of ['phone', 'desktop'] as const) {
    test(`works and passes axe on a ${size}`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await openMenu(page);
      await newDish(page);
      await expect(page.getByLabel('Nombre', { exact: true })).toBeFocused();
      await animationsEnded(page);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      expect(violations.map((v) => v.id)).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});
