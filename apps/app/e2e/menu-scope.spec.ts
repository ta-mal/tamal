import { expect, type Page, test } from './scoped';
import { openDish } from './menu-helpers';
import { navigation, signInDemo } from './shell-helpers';

/** TM-743: a dish is first made for every location; a manager limited to one of several
 * locations is refused that (403), and the dish is then made for their own location. The mock
 * never refuses, so these tests make it refuse. Names are unique per run: the mock is shared. */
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

/** The server's answer to a limited manager who asks for a dish at every location. */
async function refuseUnscoped(page: Page, keys: (string | undefined)[] = []) {
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/v1/menu/items', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    keys.push(route.request().headers()['idempotency-key']);
    if ('location_id' in body) return route.fallback();
    return route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'forbidden', message: 'x', message_es: 'No tienes permiso.' },
      }),
    });
  });
  return bodies;
}

test.describe('a manager limited to one of several locations (TM-743)', () => {
  test('a new dish refused for every location is made for their own', async ({ page }) => {
    const keys: (string | undefined)[] = [];
    const bodies = await refuseUnscoped(page, keys);
    await openMenu(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const name = unique('Gordita');
    await fillNew(page, name, '40');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(
      `“${name}” quedó en el menú, solo en `,
    );
    expect(bodies).toHaveLength(2);
    expect(Object.keys(bodies[0] ?? {})).not.toContain('location_id');
    expect(typeof bodies[1]?.location_id).toBe('string');
    expect(bodies[1]).toMatchObject({ name, price: 4000 });
    // The mock ignores keys, so say it here: the two creates are two different requests.
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[0]).not.toBe(keys[1]);
  });

  test('a copy refused for every location is made for their own', async ({ page }) => {
    await openMenu(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const name = unique('Huarache');
    await fillNew(page, name, '60');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
    await openDish(page, name);
    const bodies = await refuseUnscoped(page);
    await page.getByRole('button', { name: 'Duplicar' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(`“${name} (copia)”, solo en `);
    expect(bodies).toHaveLength(2);
    expect(typeof bodies[1]?.location_id).toBe('string');
  });

  test('another refusal is shown as it is and nothing is retried for a location', async ({
    page,
  }) => {
    await openMenu(page);
    let posts = 0;
    await page.route('**/v1/menu/items', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts += 1;
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'internal', message: 'x', message_es: 'Algo falló.' },
        }),
      });
    });
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await fillNew(page, unique('Sope'), '30');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.getByRole('alert')).toContainText('Algo falló.');
    expect(posts).toBe(1);
  });

  test('where the server accepts a dish for every location, none is limited to one', async ({
    page,
  }) => {
    await openMenu(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await fillNew(page, unique('Sincronizada'), '10');
    const created = page.waitForRequest(
      (r) => r.url().endsWith('/v1/menu/items') && r.method() === 'POST',
    );
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    expect(Object.keys((await created).postDataJSON() as object)).not.toContain('location_id');
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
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

test.describe('a manager limited to several locations (TM-765)', () => {
  test('a refused dish asks which location, and is made for the one picked', async ({ page }) => {
    const places = await limitedToTwo(page);
    const keys: (string | undefined)[] = [];
    const bodies = await refuseUnscoped(page, keys);
    await openMenu(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const name = unique('Tlayuda');
    await fillNew(page, name, '90');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.getByLabel('Sucursal del platillo')).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('Elige en cuál se venderá.');
    expect(bodies).toHaveLength(1);
    // Asking again with no location picked sends nothing more.
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.getByRole('alert')).toContainText('Elige en cuál se venderá.');
    expect(bodies).toHaveLength(1);
    await page.getByLabel('Sucursal del platillo').selectOption({ label: 'Polanco' });
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText(
      `“${name}” quedó en el menú, solo en Polanco.`,
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ name, location_id: places[1]?.id });
    expect(keys[0]).not.toBe(keys[1]);
  });

  test('a new category refused to a limited manager says who can make it', async ({ page }) => {
    await limitedToTwo(page);
    await page.route('**/v1/menu/categories', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'forbidden', message: 'x', message_es: 'No tienes permiso.' },
        }),
      });
    });
    await openMenu(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await page.getByLabel('Nombre', { exact: true }).fill(unique('Cecina'));
    await page
      .getByLabel('Categoría', { exact: true })
      .selectOption({ label: '＋ Nueva categoría' });
    await page.getByLabel('Nombre de la categoría nueva').fill(unique('Antojos'));
    await page.getByLabel('Precio con IVA').fill('50');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'Pídele a un dueño o administrador que la cree.',
    );
  });
});
