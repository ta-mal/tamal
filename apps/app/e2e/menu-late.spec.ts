import { expect, type Page, test } from './scoped';
import { createDish, openDish, openMenu, openTab, said } from './menu-helpers';
import { SIZES } from './shell-helpers';

/**
 * The menu, TM-772 and #813: a copy refused to a limited manager asks for a location, and a late
 * answer of the modifier-group form closes only the form it belongs to. Each test makes its own
 * dishes (unique names) and runs under its own `X-Mock-Scope`.
 */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

/** Holds the answer to every request of this method and path until `release()`. */
async function hold(page: Page, method: string, path: (p: string) => boolean) {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => path(url.pathname),
    async (route) => {
      if (route.request().method() !== method) return route.fallback();
      await gate;
      return route.fallback();
    },
  );
  const sent = page.waitForRequest((r) => r.method() === method && path(new URL(r.url()).pathname));
  return { release, sent };
}

/** The account is limited to two locations: `GET /v1/me` and the list of locations say so. */
async function limitedToTwo(page: Page): Promise<{ id: string; name: string }[]> {
  const places = [
    { id: '00000000-0000-4000-8000-0000000000e1', name: 'Centro' },
    { id: '00000000-0000-4000-8000-0000000000e2', name: 'Polanco' },
  ];
  await page.route(
    (url) => url.pathname === '/v1/me',
    async (route) => {
      const answer = await route.fetch();
      const me = (await answer.json()) as Record<string, unknown>;
      me.all_locations = false;
      me.locations = places;
      await route.fulfill({ response: answer, json: me });
    },
  );
  await page.route(
    (url) => url.pathname === '/v1/locations',
    async (route) => {
      try {
        const answer = await route.fetch();
        const list = (await answer.json()) as { items: Record<string, unknown>[] };
        const first = list.items[0] ?? {};
        list.items = places.map((p) => ({ ...first, ...p }));
        await route.fulfill({ response: answer, json: list });
      } catch {
        // The app dropped this request (a reload started); nothing to answer.
      }
    },
  );
  return places;
}

test.describe('a copy refused to a manager limited to several locations (TM-772)', () => {
  test('asks for a location, moves focus to it and makes the copy there', async ({ page }) => {
    const places = await limitedToTwo(page);
    await openMenu(page);
    const name = unique('Enchilada');
    await createDish(page, name, '70');
    const bodies: Record<string, unknown>[] = [];
    await page.route('**/v1/menu/items', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON() as Record<string, unknown>;
      bodies.push(body);
      if ('location_id' in body) return route.fallback();
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'forbidden', message: 'x', message_es: 'No tienes permiso.' },
        }),
      });
    });
    await openDish(page, name);
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    const picker = page.getByLabel('Sucursal del platillo');
    await expect(picker).toBeFocused();
    await expect(picker).toHaveAttribute('aria-invalid', 'true');
    const message = page.getByRole('alert');
    await expect(message).toContainText('Elige en cuál se venderá.');
    await expect(picker).toHaveAttribute(
      'aria-describedby',
      (await message.getAttribute('id')) ?? '',
    );
    // Asked again with none picked, it sends nothing and the focus is back on the picker (#799).
    await page.getByLabel('Precio con IVA').focus();
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(picker).toBeFocused();
    expect(bodies).toHaveLength(1);
    await picker.selectOption({ label: 'Polanco' });
    await expect(picker).not.toHaveAttribute('aria-invalid', 'true');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await said(page, `“${name} (copia)” quedó en el menú, solo en Polanco.`);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ location_id: places[1]?.id });
  });
});

const isGroups = (p: string) => p === '/v1/menu/modifier-groups';
const isGroup = (p: string) => p.startsWith('/v1/menu/modifier-groups/');
const group = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Grupos de modificadores' })
    .getByRole('button', { name: new RegExp(name) });

async function openGroups(page: Page): Promise<void> {
  await openMenu(page);
  await openTab(page, 'Modificadores');
  await expect(page.getByRole('button', { name: /Nuevo grupo/ })).toBeVisible();
}

async function fillGroup(page: Page, name: string): Promise<void> {
  await page.getByLabel('Nombre del grupo').fill(name);
  await page.getByLabel('Nombre de la opción 1').fill('Verde');
  await page.getByLabel('Nombre de la opción 2').fill('Roja');
}

async function makeGroup(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: /Nuevo grupo/ }).click();
  await fillGroup(page, name);
  await page.getByRole('button', { name: 'Crear grupo' }).click();
  await expect(page.locator('p[role="status"]')).toContainText(`El grupo “${name}” quedó creado.`);
}

test.describe('a late answer of the modifier-group form (#813)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(SIZES.desktop);
  });

  test('a new group answered late does not close a second new-group form', async ({ page }) => {
    await openGroups(page);
    const other = unique('Tamaños');
    const first = unique('Salsas');
    await makeGroup(page, other);
    await page.getByRole('button', { name: /Nuevo grupo/ }).click();
    await fillGroup(page, first);
    const held = await hold(page, 'POST', isGroups);
    await page.getByRole('button', { name: 'Crear grupo' }).click();
    await held.sent;
    await group(page, other).click();
    await page.getByRole('button', { name: /Nuevo grupo/ }).click();
    await page.getByLabel('Nombre del grupo').fill('Borrador');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(
      `El grupo “${first}” quedó creado.`,
    );
    await expect(page.getByLabel('Nombre del grupo')).toHaveValue('Borrador');
  });

  test('a save answered late leaves the form of another group open', async ({ page }) => {
    await openGroups(page);
    const a = unique('Término');
    const b = unique('Extras');
    await makeGroup(page, a);
    await makeGroup(page, b);
    await group(page, a).click();
    await page.getByLabel('Precio extra de la opción 1').fill('3');
    const held = await hold(page, 'PATCH', isGroup);
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await held.sent;
    await group(page, b).click();
    await page.getByLabel('Precio extra de la opción 1').fill('9');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${a}” se guardó.`);
    await expect(page.getByLabel('Nombre del grupo')).toHaveValue(b);
    await expect(page.getByLabel('Precio extra de la opción 1')).toHaveValue('9');
  });

  test('a save answered late does not close the same group opened again', async ({ page }) => {
    await openGroups(page);
    const a = unique('Salsa');
    const b = unique('Queso');
    await makeGroup(page, a);
    await makeGroup(page, b);
    await group(page, a).click();
    await page.getByLabel('Precio extra de la opción 1').fill('3');
    const held = await hold(page, 'PATCH', isGroup);
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await held.sent;
    await group(page, b).click();
    await group(page, a).click();
    await page.getByLabel('Precio extra de la opción 1').fill('7');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${a}” se guardó.`);
    await expect(page.getByLabel('Nombre del grupo')).toHaveValue(a);
    await expect(page.getByLabel('Precio extra de la opción 1')).toHaveValue('7');
  });

  test('an archive answered late closes the form of the same group opened again', async ({
    page,
  }) => {
    await openGroups(page);
    const a = unique('Guarnición');
    const b = unique('Bebida');
    await makeGroup(page, a);
    await makeGroup(page, b);
    await group(page, a).click();
    await page.getByRole('button', { name: 'Archivar' }).click();
    const held = await hold(page, 'DELETE', isGroup);
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await held.sent;
    await group(page, b).click();
    await group(page, a).click();
    await page.getByLabel('Precio extra de la opción 1').fill('4');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${a}” se archivó.`);
    await expect(page.getByLabel('Nombre del grupo')).toHaveCount(0);
    await expect(group(page, a)).toHaveCount(0);
  });

  test('an archive answered late leaves the form of another group open', async ({ page }) => {
    await openGroups(page);
    const a = unique('Picante');
    const b = unique('Pan');
    await makeGroup(page, a);
    await makeGroup(page, b);
    await group(page, a).click();
    await page.getByRole('button', { name: 'Archivar' }).click();
    const held = await hold(page, 'DELETE', isGroup);
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await held.sent;
    await group(page, b).click();
    await page.getByLabel('Precio extra de la opción 1').fill('2');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${a}” se archivó.`);
    await expect(page.getByLabel('Nombre del grupo')).toHaveValue(b);
    await expect(page.getByLabel('Precio extra de la opción 1')).toHaveValue('2');
  });
});
