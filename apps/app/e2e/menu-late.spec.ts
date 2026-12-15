import { expect, type Page, test } from './scoped';
import { openDish } from './menu-helpers';
import { navigation, signInDemo, SIZES } from './shell-helpers';

/**
 * The menu editor, TM-786 and TM-772: a late answer closes only the form it belongs to, even
 * when a form with the same key was opened again meanwhile; a copy refused to a limited manager
 * asks for a location and says to press "Duplicar" again. Each test makes its own dishes (unique
 * names) and runs under its own `X-Mock-Scope`.
 */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function openMenu(page: Page): Promise<void> {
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
  await expect(page.getByRole('list', { name: 'Platillos del menú' })).toBeVisible();
}

async function fillNew(page: Page, name: string, price: string): Promise<void> {
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill(price);
}

async function create(page: Page, name: string, price: string): Promise<void> {
  await page.getByRole('button', { name: /Nuevo platillo/ }).click();
  await fillNew(page, name, price);
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await expect(page.locator('p[role="status"]')).toContainText(`“${name}” quedó en el menú.`);
}

/** For rows clicked while a request is held (`held.sent` to `held.release()`): the search of
 * `openDish` does not narrow the list then, and no list reload lands between the held request
 * and its release, so the list cannot move under the click. Outside a hold, open a dish with
 * `openDish`. */
const row = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(name) });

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

const isItems = (p: string) => p === '/v1/menu/items';
const isItem = (p: string) => p.startsWith('/v1/menu/items/');

test.describe('a late answer of the menu form (TM-786)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(SIZES.desktop);
  });

  test('a new dish answered late does not close a second new-dish form', async ({ page }) => {
    await openMenu(page);
    const other = unique('Sope');
    const first = unique('Tlayuda');
    await create(page, other, '30');
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await fillNew(page, first, '50');
    const held = await hold(page, 'POST', isItems);
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await held.sent;
    // Meanwhile: another dish, then a new form again, with text typed in it.
    await row(page, other).click();
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await page.getByLabel('Nombre', { exact: true }).fill('Borrador');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${first}” quedó en el menú.`);
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue('Borrador');
  });

  test('a save answered late does not close the same dish opened again', async ({ page }) => {
    await openMenu(page);
    const a = unique('Gordita');
    const b = unique('Quesadilla');
    await create(page, a, '40');
    await create(page, b, '45');
    await openDish(page, a);
    await page.getByLabel('Precio con IVA').fill('41');
    const held = await hold(page, 'PATCH', isItem);
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await held.sent;
    await row(page, b).click();
    await row(page, a).click();
    await page.getByLabel('Precio con IVA').fill('77');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${a}” se guardó.`);
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(a);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('77');
  });

  test('a copy answered late leaves the form of another dish open', async ({ page }) => {
    await openMenu(page);
    const a = unique('Torta');
    const b = unique('Pozole');
    await create(page, a, '60');
    await create(page, b, '95');
    await openDish(page, a);
    const held = await hold(page, 'POST', isItems);
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await held.sent;
    await row(page, b).click();
    await page.getByLabel('Precio con IVA').fill('96');
    held.release();
    await expect(row(page, `${a} \\(copia\\)`)).toBeVisible();
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(b);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('96');
  });

  test('a copy answered late does not close the same dish opened again', async ({ page }) => {
    await openMenu(page);
    const a = unique('Flauta');
    const b = unique('Elote');
    await create(page, a, '55');
    await create(page, b, '35');
    await openDish(page, a);
    const held = await hold(page, 'POST', isItems);
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await held.sent;
    await row(page, b).click();
    await row(page, a).click();
    await page.getByLabel('Precio con IVA').fill('58');
    held.release();
    await expect(row(page, `${a} \\(copia\\)`)).toBeVisible();
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(a);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('58');
  });

  test('an archive answered late closes the form of the same dish opened again (#806)', async ({
    page,
  }) => {
    await openMenu(page);
    const a = unique('Chilaquiles');
    const b = unique('Birria');
    await create(page, a, '85');
    await create(page, b, '120');
    await openDish(page, a);
    await page.getByRole('button', { name: 'Archivar' }).click();
    const held = await hold(page, 'DELETE', isItem);
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await held.sent;
    await row(page, b).click();
    await row(page, a).click();
    await page.getByLabel('Precio con IVA').fill('88');
    held.release();
    // The dish is archived: its reopened form must not stay editable.
    await expect(page.locator('p[role="status"]')).toContainText(`“${a}” se archivó.`);
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Guardar cambios' })).toHaveCount(0);
    await expect(row(page, a)).toHaveCount(0);
  });

  test('an archive answered late leaves the form of another dish open', async ({ page }) => {
    await openMenu(page);
    const a = unique('Pambazo');
    const b = unique('Tostada');
    await create(page, a, '50');
    await create(page, b, '40');
    await openDish(page, a);
    await page.getByRole('button', { name: 'Archivar' }).click();
    const held = await hold(page, 'DELETE', isItem);
    await page.getByRole('button', { name: 'Sí, archivar' }).click();
    await held.sent;
    await row(page, b).click();
    await page.getByLabel('Precio con IVA').fill('41');
    held.release();
    await expect(page.locator('p[role="status"]')).toContainText(`“${a}” se archivó.`);
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(b);
    await expect(page.getByLabel('Precio con IVA')).toHaveValue('41');
  });
});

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
  test('asks for a location, moves focus to it and says to press "Duplicar" again', async ({
    page,
  }) => {
    const places = await limitedToTwo(page);
    await openMenu(page);
    const name = unique('Enchilada');
    await create(page, name, '70');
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
    const picker = page.getByLabel('Sucursal del platillo');
    await expect(picker).toBeVisible();
    await expect(picker).toBeFocused();
    await expect(picker).toHaveAttribute('aria-invalid', 'true');
    const message = page.getByRole('alert');
    await expect(message).toContainText('“Duplicar”');
    await expect(picker).toHaveAttribute(
      'aria-describedby',
      (await message.getAttribute('id')) ?? '',
    );
    // Pressing "Guardar cambios" instead does not claim there is nothing to save.
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(message).toContainText('presiona “Duplicar”');
    await expect(message).not.toContainText('No cambiaste nada');
    await picker.selectOption({ label: 'Polanco' });
    await expect(picker).not.toHaveAttribute('aria-invalid', 'true');
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(
      `Se creó “${name} (copia)”, solo en Polanco.`,
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ location_id: places[1]?.id });
  });

  test('a second "Duplicar" with no location returns focus to the picker (#799)', async ({
    page,
  }) => {
    await limitedToTwo(page);
    await openMenu(page);
    const name = unique('Sincronizada');
    await create(page, name, '65');
    await page.route('**/v1/menu/items', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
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
    const picker = page.getByLabel('Sucursal del platillo');
    await expect(picker).toBeFocused();
    await page.getByLabel('Precio con IVA').focus();
    await expect(picker).not.toBeFocused();
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(page.getByRole('alert')).toContainText('“Duplicar”');
    await expect(picker).toBeFocused();
  });

  test('after a location is picked, "Guardar cambios" does not ask for it again (#799)', async ({
    page,
  }) => {
    await limitedToTwo(page);
    await openMenu(page);
    const name = unique('Panucho');
    await create(page, name, '45');
    await page.route('**/v1/menu/items', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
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
    await page.getByLabel('Sucursal del platillo').selectOption({ label: 'Centro' });
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    const message = page.getByRole('alert');
    await expect(message).toContainText('Presiona “Duplicar”');
    await expect(message).not.toContainText('elige la sucursal');
    await expect(message).not.toContainText('No cambiaste nada');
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
  await page.getByRole('button', { name: 'Modificadores', exact: true }).click();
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
