import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import {
  carta,
  createDish,
  dishPanel,
  dishRow,
  newDish,
  openDish,
  openMenu,
  openTab,
  said,
} from './menu-helpers';
import { makeDishes, OWNER } from './r6-helpers';
import { SIZES } from './shell-helpers';

/** The menu editor's modifier groups, the groups on a dish and "Agotado" (#158), on the
 * manager's side against the mock. Names are unique per run: the mock is shared by every
 * browser's tests. */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function openGroups(page: Page): Promise<void> {
  await openMenu(page);
  await openTab(page, 'Modificadores');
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
  await openTab(page, 'Platillos');
  await expect(carta(page)).toBeVisible();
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
    await newDish(page);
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

  test('"Agotado" is saved with the rest, in one request', async ({ page }) => {
    await openMenu(page);
    const dish = unique('Pozole agotable');
    await createDish(page, dish, '90');
    await openDish(page, dish);
    const sent: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH') sent.push(r.postDataJSON() as Record<string, unknown>);
    });
    await page.getByLabel('Precio con IVA').fill('95');
    await page.getByRole('button', { name: 'Marcar como agotado' }).click();
    await expect(page.getByRole('button', { name: 'Volver a vender' })).toBeVisible();
    expect(sent).toHaveLength(0);
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await said(page, `“${dish}” se guardó.`);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ is_available: false, price: 9500, version: 1 });
    await expect(dishRow(page, dish)).toContainText('Agotado');
    await expect(dishRow(page, dish)).toContainText('$95.00');
    // Only the mark: put back on sale.
    await openDish(page, dish);
    await page.getByRole('button', { name: 'Volver a vender' }).click();
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await said(page, `“${dish}” se vende otra vez.`);
    expect(sent[1]).toEqual({
      is_available: true,
      location_id: expect.any(String) as unknown,
      version: 2,
    });
    await expect(dishRow(page, dish)).not.toContainText('Agotado');
  });

  test('a mark not saved is asked about on closing', async ({ page }) => {
    await openMenu(page);
    const dish = unique('Menudo');
    await createDish(page, dish, '90');
    await openDish(page, dish);
    await page.getByRole('button', { name: 'Marcar como agotado' }).click();
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await expect(page.getByRole('alert')).toContainText('¿Salir sin guardar?');
    await page.getByRole('button', { name: 'Salir sin guardar' }).click();
    await expect(dishPanel(page)).toHaveCount(0);
    await expect(dishRow(page, dish)).not.toContainText('Agotado');
  });

  /** Someone else marks the dish. On the real API a tablet's mark does not move the dish's
   * version, so the server would take the stale save (`app.pos_set_item_availability`). */
  async function mark(page: Page, id: string, available: boolean): Promise<void> {
    const headers = OWNER;
    await page.request.patch(`/v1/menu/items/${id}`, {
      headers,
      data: { is_available: available },
    });
  }
  const onSale = async (page: Page, id: string) =>
    (
      (await (await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER })).json()) as {
        is_available: boolean;
      }
    ).is_available;

  test('a save that does not touch "Agotado" leaves a mark made meanwhile (C4)', async ({
    page,
  }) => {
    const dish = unique('Caldo');
    const [id = ''] = await makeDishes(page, [dish]);
    await openMenu(page);
    await openDish(page, dish);
    await page.getByLabel('Precio con IVA').fill('71');
    await mark(page, id, false);
    const sent = page.waitForRequest((r) => r.method() === 'PATCH');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    expect((await sent).postDataJSON()).not.toHaveProperty('is_available');
    await said(page, `“${dish}” se guardó.`);
    expect(await onSale(page, id)).toBe(false);
    await expect(dishRow(page, dish)).toContainText('Agotado');
  });

  test('after a mark gave way to another, nothing is left to save (C4)', async ({ page }) => {
    const dish = unique('Pancita');
    const [id = ''] = await makeDishes(page, [dish]);
    await openMenu(page);
    await openDish(page, dish);
    await page.getByRole('button', { name: 'Marcar como agotado' }).click();
    await mark(page, id, false);
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByRole('alert')).toContainText(
      '“Agotado” cambió desde que abriste el platillo',
    );
    await expect(page.getByRole('button', { name: 'Volver a vender' })).toBeVisible();
    // Closes without asking: the panel holds nothing of its own.
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await expect(dishPanel(page)).toHaveCount(0);
  });

  test('a mark changed meanwhile is not undone: nothing is written and what was typed stays (C4)', async ({
    page,
  }) => {
    const dish = unique('Birria');
    const [id = ''] = await makeDishes(page, [dish]);
    await mark(page, id, false);
    await openMenu(page);
    await openDish(page, dish);
    await page.getByLabel('Precio con IVA').fill('88');
    await page.getByRole('button', { name: 'Volver a vender' }).click();
    // Put back and sold out again since this panel was opened: it reads the same, and is not.
    await mark(page, id, true);
    await mark(page, id, false);
    const sent: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH') sent.push(r.postDataJSON() as Record<string, unknown>);
    });
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByRole('alert')).toContainText(
      '“Agotado” cambió desde que abriste el platillo',
    );
    expect(sent).toHaveLength(0);
    expect(await onSale(page, id)).toBe(false);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('88');
    await expect(page.getByRole('button', { name: 'Volver a vender' })).toBeVisible();
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await said(page, `“${dish}” se guardó.`);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ price: 8800 });
    expect(sent[0]).not.toHaveProperty('is_available');
    expect(await onSale(page, id)).toBe(false);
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
