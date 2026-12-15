import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { openDish } from './menu-helpers';
import { navigation, signInDemo, SIZES } from './shell-helpers';

/** The menu editor (#158) on the manager's side, against the mock. Names are unique per run:
 * the mock is shared by every browser's tests. */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function openMenu(page: Page): Promise<void> {
  await signInDemo(page, 'gerente');
  const direct = navigation(page).getByRole('button', { name: 'Menú' });
  if ((await direct.count()) > 0) {
    await direct.click();
  } else {
    // A phone keeps it under "Más".
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Menú/ })
      .click();
  }
  await expect(page.getByRole('list', { name: 'Platillos del menú' })).toBeVisible();
}

async function create(page: Page, name: string, price: string): Promise<void> {
  await page.getByRole('button', { name: /Nuevo platillo/ }).click();
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill(price);
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await expect(page.locator('p[role="status"]')).toContainText(`“${name}” quedó en el menú.`);
}

/** Only for reading a row; open a dish with `openDish`, since a click on this row can miss. */
function row(page: Page, name: string) {
  return page.getByRole('button', { name: new RegExp(name) });
}

test.describe('the menu editor', () => {
  test('a dish with a name, a category and a price is in the menu in seconds', async ({ page }) => {
    await openMenu(page);
    const name = unique('Torta de prueba');
    const started = Date.now();
    const sent = page.waitForRequest(
      (r) => r.url().endsWith('/v1/menu/items') && r.method() === 'POST',
    );
    await create(page, name, '85.50');
    expect(Date.now() - started).toBeLessThan(30_000);
    // Integer centavos on the wire, never pesos or a float.
    expect((await sent).postDataJSON()).toMatchObject({ name, price: 8550 });
    await expect(row(page, name)).toContainText('$85.50');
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
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('120');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  test('a dish changed by someone else keeps what was typed and saves on the next try', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Enchilada');
    await create(page, name, '70');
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
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” se guardó.`);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ price: 7500 });
  });

  test('says what is missing before it asks the server', async ({ page }) => {
    await openMenu(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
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
    await create(page, name, '40');
    await page.getByLabel('Buscar platillo').fill(name);
    await expect(
      page.getByRole('list', { name: 'Platillos del menú' }).getByRole('listitem'),
    ).toHaveCount(1);
    await openDish(page, name);
    await page.getByLabel('Precio con IVA').fill('45');
    const sent = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    expect((await sent).postDataJSON()).toMatchObject({ price: 4500, version: 1 });
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” se guardó.`);
    await expect(row(page, name)).toContainText('$45.00');
    await page.getByLabel('Buscar platillo').fill('zzzz-no-existe');
    await expect(page.getByText('Ningún platillo coincide con lo que buscas.')).toBeVisible();
  });

  test('duplicates a dish and opens the copy to edit', async ({ page }) => {
    await openMenu(page);
    const name = unique('Sope');
    await create(page, name, '30');
    await openDish(page, name);
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(`“${name} (copia)”`);
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(`${name} (copia)`);
    await expect(row(page, `${name} \\(copia\\)`)).toContainText('$30.00');
  });

  test('archives a dish only after asking', async ({ page }) => {
    await openMenu(page);
    const name = unique('Quesadilla');
    await create(page, name, '55');
    await openDish(page, name);
    await page.getByRole('button', { name: 'Archivar' }).click();
    await expect(page.getByText(`¿Archivar “${name}”?`)).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).last().click();
    await expect(row(page, name)).toBeVisible();
    await page.getByRole('button', { name: 'Archivar' }).click();
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” se archivó.`);
    await expect(row(page, name)).toHaveCount(0);
  });

  test('makes a new category from the form', async ({ page }) => {
    await openMenu(page);
    const category = unique('Postres');
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await page.getByLabel('Nombre', { exact: true }).fill(unique('Flan'));
    await page
      .getByLabel('Categoría', { exact: true })
      .selectOption({ label: '＋ Nueva categoría' });
    await page.getByLabel('Nombre de la categoría nueva').fill(category);
    await page.getByLabel('Precio con IVA').fill('60');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
    await expect(page.getByLabel('Filtrar por categoría')).toContainText(category);
  });

  test('a dish gets a station and a tax rate on create, then both change on edit (#158)', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Refresco');
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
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
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” quedó en el menú.`);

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
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” se guardó.`);
    await openDish(page, name);
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0');
    await expect(page.getByLabel('Estación', { exact: true })).toHaveValue('');
  });

  test('"Como el restaurante" puts a dish back on the restaurant rate (#158)', async ({ page }) => {
    await openMenu(page);
    const name = unique('Café');
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('35');
    await page.getByLabel('IVA', { exact: true }).selectOption({ label: 'Sin IVA (0 %)' });
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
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
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” se guardó.`);
    await openDish(page, name);
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0.16');
  });

  test('a dish opened right after a save shows what was saved, before the list reloads (#753)', async ({
    page,
  }) => {
    await openMenu(page);
    const name = unique('Atole');
    await create(page, name, '20');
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
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” se guardó.`);
    // No search here: it is a list reload too, so it would wait out the held one and the row
    // would then hold server data, not what the save left before the reload (#753).
    await row(page, name).click();
    await expect(page.getByLabel('IVA', { exact: true })).toHaveValue('0');
    // The reload was really held while the row was open.
    expect(held).toBeGreaterThan(0);
  });

  test('a save answer that arrives late leaves the form of another dish open (#783)', async ({
    page,
  }) => {
    await page.setViewportSize(SIZES.desktop);
    await openMenu(page);
    const first = unique('Sope');
    const second = unique('Gordita');
    await create(page, first, '30');
    await create(page, second, '40');
    await openDish(page, first);
    await page.getByLabel('Precio con IVA').fill('31');
    // Hold the save's answer until the other dish is open and has text typed in it.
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
    const patched = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await patched;
    // No search while the save is held: it would filter the list to this dish, and its form is
    // not what is open. Nothing reloads the list before the save's answer, so it cannot move
    // under this click.
    await row(page, second).click();
    await page.getByLabel('Precio con IVA').fill('44');
    release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${first}” se guardó.`);
    // The answer belongs to the first dish: the second one's form stays, with what was typed.
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(second);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('44');
    // And the first dish's save is in the list.
    await expect(row(page, first)).toContainText('$31.00');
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
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('45');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(row(page, name)).toContainText('$45.00', quick);
    // No search here: it reloads the list, and this test holds every reload on purpose, so the
    // list cannot move under this click either.
    await row(page, name).click();
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(row(page, `${name} \\(copia\\)`)).toContainText('$45.00', quick);
    await page.getByRole('button', { name: 'Archivar' }).click();
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(row(page, `${name} \\(copia\\)`)).toHaveCount(0, quick);
    expect(held).toBeGreaterThan(0);
  });

  for (const size of ['phone', 'desktop'] as const) {
    test(`works and passes axe on a ${size}`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await openMenu(page);
      await page.getByRole('button', { name: /Nuevo platillo/ }).click();
      await expect(page.getByLabel('Nombre', { exact: true })).toBeFocused();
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
