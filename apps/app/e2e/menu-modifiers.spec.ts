import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo, SIZES } from './shell-helpers';

/** The menu editor's modifier groups, the groups on a dish and "Agotado" (#158), on the
 * manager's side against the mock. Names are unique per run: the mock is shared by every
 * browser's tests. */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function openGroups(page: Page): Promise<void> {
  await signInDemo(page, 'gerente');
  const direct = navigation(page).getByRole('button', { name: 'Menú' });
  if ((await direct.count()) > 0) {
    await direct.click();
  } else {
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Menú/ })
      .click();
  }
  await page.getByRole('button', { name: 'Modificadores', exact: true }).click();
  await expect(page.getByRole('button', { name: /Nuevo grupo/ })).toBeVisible();
}

async function fillNewGroup(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: /Nuevo grupo/ }).click();
  await page.getByLabel('Nombre del grupo').fill(name);
  await page.getByLabel('Nombre de la opción 1').fill('Verde');
  await page.getByLabel('Nombre de la opción 2').fill('Roja');
  await page.getByLabel('Precio extra de la opción 2').fill('5.5');
}

/** The dishes tab, once its list (and so the categories) has loaded. */
async function openDishes(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Platillos', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Platillos del menú' })).toBeVisible();
}

/** Opens a saved dish. The list is the whole shared menu and other tests add dishes to it, so a
 * reload can slide a row down between the click's press and release and the click does nothing:
 * search for the dish first, so the one row cannot move. */
async function openDish(page: Page, dish: string): Promise<void> {
  await page.getByLabel('Buscar platillo').fill(dish);
  const rows = page.getByRole('list', { name: 'Platillos del menú' }).getByRole('listitem');
  await expect(rows).toHaveCount(1);
  await rows.getByRole('button', { name: new RegExp(dish) }).click();
}

function row(page: Page, name: string) {
  return page.getByRole('list', { name: 'Grupos de modificadores' }).getByRole('button', {
    name: new RegExp(name),
  });
}

async function makeGroup(page: Page, name: string): Promise<void> {
  await fillNewGroup(page, name);
  await page.getByRole('button', { name: 'Crear grupo' }).click();
  await expect(page.locator('p[role="status"]')).toContainText(`El grupo “${name}” quedó creado.`);
}

test.describe('modifier groups', () => {
  test('a group with options and a price is created, sent in integer centavos', async ({
    page,
  }) => {
    await openGroups(page);
    const name = unique('Salsas');
    const sent = page.waitForRequest(
      (r) => r.url().endsWith('/v1/menu/modifier-groups') && r.method() === 'POST',
    );
    await makeGroup(page, name);
    const request = await sent;
    expect(request.headers()['idempotency-key']).toBeTruthy();
    expect(request.postDataJSON()).toMatchObject({
      name,
      min_select: 0,
      max_select: 1,
      options: [
        { name: 'Verde', price_delta: 0, sort_order: 1 },
        { name: 'Roja', price_delta: 550, sort_order: 2 },
      ],
    });
    await expect(row(page, name)).toContainText('Verde, Roja');
    await expect(row(page, name)).toContainText('Opcional · 2 opciones');
  });

  test('a create tried again after a failure carries the same idempotency key', async ({
    page,
  }) => {
    await openGroups(page);
    const keys: (string | undefined)[] = [];
    await page.route('**/v1/menu/modifier-groups', async (route) => {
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
    const name = unique('Extras');
    await fillNewGroup(page, name);
    await page.getByRole('button', { name: 'Crear grupo' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: 'Crear grupo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó creado.');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  test('a group changed by someone else keeps what was typed and saves on the next try', async ({
    page,
  }) => {
    await openGroups(page);
    const name = unique('Tamaño');
    await makeGroup(page, name);
    await row(page, name).click();
    const bodies: unknown[] = [];
    await page.route('**/v1/menu/modifier-groups/*', async (route) => {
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
    await page.getByLabel('Precio extra de la opción 1').fill('3');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByRole('alert')).toContainText('Lo que escribiste se conservó');
    await expect(page.getByLabel('Precio extra de la opción 1')).toHaveValue('3');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(`El grupo “${name}” se guardó.`);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ options: [{ price_delta: 300 }, { price_delta: 550 }] });
  });

  test('says what is missing before it asks the server', async ({ page }) => {
    await openGroups(page);
    await page.getByRole('button', { name: /Nuevo grupo/ }).click();
    await page.getByLabel('Precio extra de la opción 1').fill('1.234');
    await page.getByLabel('Máximo por elegir').fill('0');
    await page.getByRole('button', { name: 'Crear grupo' }).click();
    await expect(page.getByText('Escribe un nombre de hasta 120 letras.')).toBeVisible();
    await expect(page.getByText(/Escribe un número entero de 1 en adelante/)).toBeVisible();
    await expect(page.getByText('Agrega al menos una opción con nombre.')).toBeVisible();
    await page.getByLabel('Nombre de la opción 1').fill('Verde');
    await page.getByRole('button', { name: 'Crear grupo' }).click();
    await expect(page.getByText(/Cada opción necesita un nombre/)).toBeVisible();
  });

  test('changes the order of the options, adds one and removes one', async ({ page }) => {
    await openGroups(page);
    const name = unique('Orden');
    await makeGroup(page, name);
    await row(page, name).click();
    await page.getByRole('button', { name: 'Bajar la opción 1' }).click();
    await page.getByRole('button', { name: 'Agregar opción' }).click();
    await expect(page.getByLabel('Nombre de la opción 3')).toBeFocused();
    await page.getByLabel('Nombre de la opción 3').fill('Habanero');
    await page.getByRole('button', { name: 'Quitar la opción 1' }).click();
    const sent = page.waitForRequest((r) => r.method() === 'PATCH');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    const body = (await sent).postDataJSON() as { options: { name: string }[]; version: number };
    expect(body.options.map((o) => o.name)).toEqual(['Verde', 'Habanero']);
    expect(body.version).toBe(1);
    await expect(row(page, name)).toContainText('Verde, Habanero');
  });

  test('archives a group only after asking', async ({ page }) => {
    await openGroups(page);
    const name = unique('Viejo');
    await makeGroup(page, name);
    await row(page, name).click();
    await page.getByRole('button', { name: 'Archivar' }).click();
    await expect(page.getByText(`¿Archivar “${name}”?`)).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).last().click();
    await expect(row(page, name)).toBeVisible();
    await page.getByRole('button', { name: 'Archivar' }).click();
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(`El grupo “${name}” se archivó.`);
    await expect(row(page, name)).toHaveCount(0);
  });

  test('a dish asks the groups ticked, in the order ticked', async ({ page }) => {
    await openGroups(page);
    const first = unique('Grupo A');
    const second = unique('Grupo B');
    await makeGroup(page, first);
    await makeGroup(page, second);
    await openDishes(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const dish = unique('Taco con grupos');
    await page.getByLabel('Nombre', { exact: true }).fill(dish);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('30');
    await page.getByLabel(new RegExp(second)).check();
    await page.getByLabel(new RegExp(first)).check();
    const sent = page.waitForRequest(
      (r) => r.url().endsWith('/v1/menu/items') && r.method() === 'POST',
    );
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    const groups = ((await sent).postDataJSON() as { modifier_group_ids: string[] })
      .modifier_group_ids;
    expect(groups).toHaveLength(2);
    // Untick one on the saved dish: the full list goes, the other stays.
    await openDish(page, dish);
    await expect(page.getByLabel(new RegExp(first))).toBeChecked();
    await page.getByLabel(new RegExp(second)).uncheck();
    const patch = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    const left = ((await patch).postDataJSON() as { modifier_group_ids: string[] })
      .modifier_group_ids;
    expect(left).toEqual([groups[1]]);
  });

  test('marks a dish sold out and puts it back on sale', async ({ page }) => {
    await openGroups(page);
    await openDishes(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const dish = unique('Pozole agotable');
    await page.getByLabel('Nombre', { exact: true }).fill(dish);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('90');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
    await openDish(page, dish);
    const item = page.getByRole('button', { name: new RegExp(dish) });
    const sent = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Marcar como agotado' }).click();
    expect((await sent).postDataJSON()).toMatchObject({ is_available: false, version: 1 });
    await expect(page.locator('p[role="status"]')).toContainText(`“${dish}” quedó agotado.`);
    await expect(item).toContainText('Agotado');
    // The form stays open on the new version: putting it back goes out with version 2.
    const back = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().includes('/v1/menu/items/'),
    );
    await page.getByRole('button', { name: 'Volver a vender' }).click();
    expect((await back).postDataJSON()).toMatchObject({ is_available: true, version: 2 });
    await expect(page.locator('p[role="status"]').first()).toContainText('se vende otra vez.');
  });

  test('a sold-out mark refused for a stale version reads the dish again and works on the next try', async ({
    page,
  }) => {
    await openGroups(page);
    await openDishes(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const dish = unique('Caldo');
    await page.getByLabel('Nombre', { exact: true }).fill(dish);
    await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Precio con IVA').fill('70');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
    await openDish(page, dish);
    let patches = 0;
    await page.route('**/v1/menu/items/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      patches += 1;
      if (patches > 1) return route.continue();
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'version_conflict', message: 'x', message_es: 'Cambió.' },
        }),
      });
    });
    await page.getByRole('button', { name: 'Marcar como agotado' }).click();
    await expect(page.getByRole('alert')).toContainText('Ya está al día');
    await page.getByRole('button', { name: 'Marcar como agotado' }).click();
    await expect(page.locator('p[role="status"]').first()).toContainText('quedó agotado.');
    expect(patches).toBe(2);
  });

  for (const size of ['phone', 'desktop'] as const) {
    test(`works and passes axe on a ${size}`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await openGroups(page);
      await page.getByRole('button', { name: /Nuevo grupo/ }).click();
      await expect(page.getByLabel('Nombre del grupo')).toBeFocused();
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
