import { expect, type Page, test } from './scoped';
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
async function refuseUnscoped(page: Page): Promise<Record<string, unknown>[]> {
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
  return bodies;
}

test.describe('a manager limited to one of several locations (TM-743)', () => {
  test('a new dish refused for every location is made for their own', async ({ page }) => {
    const bodies = await refuseUnscoped(page);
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
  });

  test('a copy refused for every location is made for their own', async ({ page }) => {
    await openMenu(page);
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const name = unique('Huarache');
    await fillNew(page, name, '60');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
    await page.getByRole('button', { name: new RegExp(name) }).click();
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
