import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * The manager sets up the floor and the stations (#159), against the mock API. The mock does
 * not remember what is written to it (a create echoes, an update answers with the change), so
 * these tests check what the screen shows from each answer and what it sent.
 */

async function openSection(page: Page, section: string): Promise<void> {
  await signInDemo(page, 'gerente');
  await navigation(page).getByRole('button', { name: 'Menú' }).click();
  await page.getByRole('button', { name: section, exact: true }).click();
  await expect(page.getByRole('heading', { name: section, level: 2 })).toBeVisible();
}

const area = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const areaNames = (page: Page) => page.getByRole('heading', { level: 3 }).allInnerTexts();

test.describe('areas and tables (#159)', () => {
  test.beforeEach(async ({ page }) => {
    await openSection(page, 'Salón y mesas');
    await expect(page.getByText('Cargando el salón…')).toHaveCount(0);
  });

  test('shows the areas in order, each with its tables and seats', async ({ page }) => {
    expect(await areaNames(page)).toEqual(['Salón', 'Terraza']);
    const salon = area(page, 'Salón');
    await expect(salon.getByRole('listitem')).toHaveCount(6);
    await expect(salon.getByRole('listitem').first()).toContainText('Mesa 1');
    await expect(salon.getByRole('listitem').first()).toContainText('4 lugares');
    await expect(area(page, 'Terraza').getByRole('listitem').first()).toContainText('Mesa T1');
  });

  test('renames an area, asking nothing it can know itself', async ({ page }) => {
    const salon = area(page, 'Salón');
    await salon.getByRole('button', { name: 'Editar Salón' }).click();
    const name = salon.getByLabel('Nombre del área');
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('Salón');
    await name.fill('   ');
    await salon.getByRole('button', { name: 'Guardar' }).click();
    await expect(salon.getByText('Escribe un nombre de hasta 120 caracteres.')).toBeVisible();

    const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/areas/'));
    await name.fill('Salón principal');
    await salon.getByRole('button', { name: 'Guardar' }).click();
    const body = (await sent).postDataJSON() as { name: string; version: number };
    expect(body).toMatchObject({ name: 'Salón principal', version: 1 });
    await expect(page.getByText('Área “Salón principal” guardada.')).toBeVisible();
    expect(await areaNames(page)).toEqual(['Salón principal', 'Terraza']);
    // Focus returns to where the manager was.
    await expect(
      area(page, 'Salón principal').getByRole('button', { name: 'Editar Salón principal' }),
    ).toBeFocused();
  });

  test('adds an area, last in the list', async ({ page }) => {
    const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/areas'));
    await page.getByLabel('Nombre del área').fill('Patio');
    await page.getByRole('button', { name: 'Agregar área' }).click();
    const body = (await sent).postDataJSON() as { name: string; sort_order: number };
    expect(body).toMatchObject({ name: 'Patio', sort_order: 3 });
    await expect(page.getByText('Área “Patio” agregada.')).toBeVisible();
    expect(await areaNames(page)).toEqual(['Salón', 'Terraza', 'Patio']);
    await expect(page.getByLabel('Nombre del área')).toHaveValue('');
  });

  test('adds a table with its seats, and refuses a label the place already has', async ({
    page,
  }) => {
    const salon = area(page, 'Salón');
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') posts.push(r.url());
    });
    // "1" exists already: refused here, before asking the server.
    await salon.getByLabel('Número o nombre de la mesa').fill('1');
    await salon.getByRole('button', { name: 'Agregar mesa' }).click();
    await expect(
      salon.getByText('Ya hay una mesa “1” en esta sucursal. Usa otro número o nombre.'),
    ).toBeVisible();
    // Seats that are not a whole number.
    await salon.getByLabel('Número o nombre de la mesa').fill('9');
    await salon.getByLabel('Lugares (opcional)').fill('dos');
    await salon.getByRole('button', { name: 'Agregar mesa' }).click();
    await expect(
      salon.getByText('Los lugares son un número entero de 1 a 999, o déjalo vacío.'),
    ).toBeVisible();
    expect(posts).toEqual([]);

    const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/tables'));
    await salon.getByLabel('Lugares (opcional)').fill('6');
    await salon.getByRole('button', { name: 'Agregar mesa' }).click();
    const body = (await sent).postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ label: '9', seats: 6, sort_order: 7 });
    await expect(page.getByText('Mesa “9” agregada.')).toBeVisible();
    await expect(salon.getByRole('listitem').last()).toContainText('Mesa 9');
    await expect(salon.getByRole('listitem').last()).toContainText('6 lugares');
  });

  test('edits a table', async ({ page }) => {
    const terraza = area(page, 'Terraza');
    await terraza.getByRole('button', { name: 'Editar mesa T2' }).click();
    const form = terraza.getByRole('form', { name: 'Editar mesa T2' });
    await form.getByLabel('Número o nombre de la mesa').fill('T2 bis');
    await form.getByLabel('Lugares (opcional)').fill('');
    const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/tables/'));
    await form.getByRole('button', { name: 'Guardar' }).click();
    // Emptying the seats sends a null, which clears them on the server.
    expect((await sent).postDataJSON()).toMatchObject({ label: 'T2 bis', seats: null });
    await expect(page.getByText('Mesa “T2 bis” guardada.')).toBeVisible();
    await expect(terraza.getByRole('listitem').nth(1)).toContainText('Mesa T2 bis');
    await expect(terraza.getByRole('listitem').nth(1)).not.toContainText('lugares');
  });

  test('archiving asks first; Escape and Cancelar keep the table', async ({ page }) => {
    const terraza = area(page, 'Terraza');
    const archive = terraza.getByRole('button', { name: 'Archivar mesa T3' });
    await archive.click();
    await expect(terraza.getByText('¿Archivar la mesa “T3”?')).toBeVisible();
    await expect(terraza.getByRole('button', { name: 'Cancelar' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(archive).toBeFocused();
    await archive.click();
    await terraza.getByRole('button', { name: 'Cancelar' }).click();
    await expect(terraza.getByRole('listitem')).toHaveCount(3);

    await archive.click();
    const sent = page.waitForRequest((r) => r.method() === 'DELETE');
    await terraza.getByRole('button', { name: 'Sí, archivar' }).click();
    expect((await sent).url()).toContain('/tables/');
    await expect(page.getByText('Mesa “T3” archivada.')).toBeVisible();
    await expect(terraza.getByRole('listitem')).toHaveCount(2);
  });

  test('moving an area down sends the new order and the list follows', async ({ page }) => {
    const sent: { id: string; body: { sort_order: number } }[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().includes('/areas/')) {
        sent.push({ id: r.url(), body: r.postDataJSON() as { sort_order: number } });
      }
    });
    await page.getByRole('button', { name: 'Bajar Salón' }).click();
    await expect(page.getByText('Área “Salón” movida.')).toBeVisible();
    expect(await areaNames(page)).toEqual(['Terraza', 'Salón']);
    // The two neighbours trade their numbers (1 and 2): two writes, nothing else touched.
    expect(sent.map((s) => s.body.sort_order).sort()).toEqual([1, 2]);
    // The ends have nothing further to move to.
    await expect(page.getByRole('button', { name: 'Subir Terraza' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Bajar Salón' })).toBeDisabled();
  });

  test('a refusal from the server is said in plain words and changes nothing', async ({ page }) => {
    await page.route('**/v1/floor/areas/*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'conflict',
            message: 'The area is in use.',
            message_es: 'Esta área tiene mesas activas. Archiva primero sus mesas.',
            details: [],
          },
        }),
      });
    });
    await area(page, 'Terraza').getByRole('button', { name: 'Archivar Terraza' }).click();
    await area(page, 'Terraza').getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'Esta área tiene mesas activas. Archiva primero sus mesas.' }),
    ).toBeVisible();
    expect(await areaNames(page)).toEqual(['Salón', 'Terraza']);
  });

  test('a create that never got an answer is retried as the same request', async ({ page }) => {
    const keys: (string | undefined)[] = [];
    const bodies: (string | null)[] = [];
    let first = true;
    await page.route('**/v1/floor/areas', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      keys.push(route.request().headers()['idempotency-key']);
      bodies.push(route.request().postData());
      if (first) {
        first = false;
        return route.abort('connectionreset');
      }
      return route.fallback();
    });
    await page.getByLabel('Nombre del área').fill('Patio');
    await page.getByRole('button', { name: 'Agregar área' }).click();
    await expect(
      page.getByText('No se pudo guardar. Revisa tu conexión e intenta de nuevo.'),
    ).toBeVisible();
    // The list changes before the retry (the last area goes): the number the new area asks for
    // would now be lower, but a retry must send the very same request.
    await area(page, 'Terraza').getByRole('button', { name: 'Archivar Terraza' }).click();
    await area(page, 'Terraza').getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(page.getByText('Área “Terraza” archivada.')).toBeVisible();
    await page.getByRole('button', { name: 'Agregar área' }).click();
    await expect(page.getByText('Área “Patio” agregada.')).toBeVisible();
    // The server stores one area for one key, so a retry never makes a second "Patio".
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('a refusal because the list was out of date shows the list again', async ({ page }) => {
    let reads = 0;
    page.on('request', (r) => {
      if (r.method() === 'GET' && r.url().includes('/v1/floor/tables')) reads += 1;
    });
    await page.route('**/v1/floor/tables/*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'conflict',
            message: 'The table is in use.',
            message_es: 'Esta mesa tiene una cuenta abierta. Ciérrala o cancélala primero.',
            details: [],
          },
        }),
      });
    });
    const before = reads;
    await area(page, 'Terraza').getByRole('button', { name: 'Archivar mesa T3' }).click();
    await area(page, 'Terraza').getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Esta mesa tiene una cuenta abierta.' }),
    ).toBeVisible();
    await expect.poll(() => reads).toBeGreaterThan(before);
  });

  test('renaming an area someone else changed says so and shows the list again', async ({
    page,
  }) => {
    let reads = 0;
    page.on('request', (r) => {
      if (r.method() === 'GET' && r.url().includes('/v1/floor/areas')) reads += 1;
    });
    await page.route('**/v1/floor/areas/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'version_conflict',
            message: 'The area is at version 4.',
            message_es: 'Esta área cambió desde que la viste. Revísala otra vez.',
            details: [],
          },
        }),
      });
    });
    const before = reads;
    const salon = area(page, 'Salón');
    await salon.getByRole('button', { name: 'Editar Salón' }).click();
    await salon.getByLabel('Nombre del área').fill('Salón nuevo');
    await salon.getByRole('button', { name: 'Guardar' }).click();
    await expect(
      salon.getByText('Esta área cambió desde que la viste. Revísala otra vez.'),
    ).toBeVisible();
    await expect.poll(() => reads).toBeGreaterThan(before);
  });

  test('a move that fails halfway shows the problem and reads the list again', async ({ page }) => {
    let reads = 0;
    page.on('request', (r) => {
      if (r.method() === 'GET' && r.url().includes('/v1/floor/tables')) reads += 1;
    });
    let writes = 0;
    await page.route('**/v1/floor/tables/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      writes += 1;
      if (writes === 1) return route.fallback();
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'internal_error',
            message: 'boom',
            message_es: 'No pudimos guardar el cambio. Intenta de nuevo.',
            details: [],
          },
        }),
      });
    });
    const before = reads;
    await area(page, 'Salón').getByRole('button', { name: 'Bajar mesa 3' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'No pudimos guardar el cambio.' }),
    ).toBeVisible();
    expect(writes).toBe(2);
    await expect.poll(() => reads).toBeGreaterThan(before);
  });

  test('an ended sign-in in the middle of a write goes back to the sign-in', async ({ page }) => {
    await page.route('**/v1/floor/areas/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'unauthenticated',
            message: 'expired',
            message_es: 'Tu sesión terminó.',
            details: [],
          },
        }),
      });
    });
    const salon = area(page, 'Salón');
    await salon.getByRole('button', { name: 'Editar Salón' }).click();
    await salon.getByLabel('Nombre del área').fill('Otro nombre');
    await salon.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible();
    await expect(page.getByText('Salón', { exact: true })).toHaveCount(0);
  });

  test('Escape does not close a form while it is saving', async ({ page }) => {
    await page.route('**/v1/floor/areas/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await new Promise((done) => setTimeout(done, 700));
      return route.fallback();
    });
    const salon = area(page, 'Salón');
    await salon.getByRole('button', { name: 'Editar Salón' }).click();
    await salon.getByLabel('Nombre del área').fill('Salón dos');
    await salon.getByRole('button', { name: 'Guardar' }).click();
    await page.keyboard.press('Escape');
    await expect(salon.getByLabel('Nombre del área')).toBeVisible();
    await expect(page.getByText('Área “Salón dos” guardada.')).toBeVisible();
  });

  test('a keyboard user can keep moving a row: focus follows it, also to the other arrow', async ({
    page,
  }) => {
    const down = page.getByRole('button', { name: 'Bajar Salón' });
    await down.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Área “Salón” movida.')).toBeVisible();
    expect(await areaNames(page)).toEqual(['Terraza', 'Salón']);
    // Salón is last now: the arrow just pressed has nowhere to go, so focus moves to the other.
    await expect(page.getByRole('button', { name: 'Subir Salón' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => areaNames(page)).toEqual(['Salón', 'Terraza']);
    await expect(page.getByRole('button', { name: 'Bajar Salón' })).toBeFocused();
  });

  test('moving a row in the middle of a list keeps the keyboard on its arrow', async ({ page }) => {
    const salon = area(page, 'Salón');
    const labels = () => salon.locator('.tablet-name').allInnerTexts();
    await salon.getByRole('button', { name: 'Bajar mesa 2' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(labels).toEqual(['Mesa 1', 'Mesa 3', 'Mesa 2', 'Mesa 4', 'Mesa 5', 'Mesa 6']);
    // The row moved in the page; the arrow just pressed still has the focus, ready for the next.
    await expect(salon.getByRole('button', { name: 'Bajar mesa 2' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(labels).toEqual(['Mesa 1', 'Mesa 3', 'Mesa 4', 'Mesa 2', 'Mesa 5', 'Mesa 6']);
    await expect(salon.getByRole('button', { name: 'Bajar mesa 2' })).toBeFocused();
  });

  test('after a move on a small screen, the arrow that holds the focus is in view', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 600, height: 360 });
    const arrow = area(page, 'Salón').getByRole('button', { name: 'Bajar mesa 2' });
    await arrow.focus();
    // Put the arrow at the very bottom edge of the screen: the row moving down takes it out.
    await arrow.evaluate((el) => {
      const gap = window.innerHeight - el.getBoundingClientRect().bottom;
      window.scrollBy(0, -gap);
    });
    await expect(arrow).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    await expect(page.getByText('Mesa “2” movida.')).toBeVisible();
    await expect(arrow).toBeFocused();
    await expect(arrow).toBeInViewport({ ratio: 1 });
  });

  test('has no accessibility violations', async ({ page }) => {
    await area(page, 'Salón').getByRole('button', { name: 'Editar Salón' }).click();
    await area(page, 'Terraza').getByRole('button', { name: 'Archivar mesa T1' }).click();
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    expect(
      violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    ).toEqual([]);
  });
});

test.describe('stations (#159)', () => {
  test.beforeEach(async ({ page }) => {
    await openSection(page, 'Estaciones');
    await expect(page.getByText('Cargando las estaciones…')).toHaveCount(0);
  });

  test('lists the stations by name with their kind', async ({ page }) => {
    const rows = page.locator('ul.tablet-list > li');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Barra');
    await expect(rows.nth(1)).toContainText('Cocina');
  });

  test('adds a station of a kind, renames one, and archives one after asking', async ({ page }) => {
    const created = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith('/stations'),
    );
    await page.getByLabel('Nombre de la estación').fill('Parrilla');
    await page.getByLabel('Tipo').selectOption('other');
    await page.getByRole('button', { name: 'Agregar estación' }).click();
    expect((await created).postDataJSON() as Record<string, unknown>).toMatchObject({
      name: 'Parrilla',
      kind: 'other',
    });
    await expect(page.getByText('Estación “Parrilla” agregada.')).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Parrilla' })).toContainText('Otra');

    const cocina = page.getByRole('listitem').filter({ hasText: 'Cocina' });
    await cocina.getByRole('button', { name: 'Editar Cocina' }).click();
    await cocina.getByLabel('Nombre de la estación').fill('Cocina caliente');
    await cocina.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('Estación “Cocina caliente” guardada.')).toBeVisible();

    const barra = page.getByRole('listitem').filter({ hasText: 'Barra' });
    await barra.getByRole('button', { name: 'Archivar Barra' }).click();
    await expect(barra.getByText('¿Archivar la estación “Barra”?')).toBeVisible();
    await barra.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(page.getByText('Estación “Barra” archivada.')).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Barra' })).toHaveCount(0);
  });
});

const second = '00000000-0000-4000-8000-0000000000d5';

/** The manager has two places (the real first one, and a second with no areas), floor open. */
async function openTwoPlaces(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/v1/me',
    async (route) => {
      const answer = await route.fetch();
      const me = (await answer.json()) as Record<string, unknown>;
      const places = await page.request.get(new URL('/v1/locations', route.request().url()).href, {
        headers: route.request().headers(),
      });
      const first = ((await places.json()) as { items: { id: string }[] }).items[0]?.id ?? '';
      me.all_locations = false;
      me.locations = [
        { id: first, name: 'Centro' },
        { id: second, name: 'Polanco' },
      ];
      await route.fulfill({ response: answer, json: me });
    },
  );
  await signInDemo(page, 'gerente');
  await navigation(page).getByRole('button', { name: 'Menú' }).click();
  await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Editar Salón' })).toBeVisible();
}

/** Where the area's and the first table's buttons are: what a tap would hit. */
async function spots(page: Page) {
  const row = page
    .getByRole('region', { name: 'Salón', exact: true })
    .getByRole('listitem')
    .first();
  const places = {
    area: await page.getByRole('button', { name: 'Editar Salón' }).boundingBox(),
    table: await row.getByRole('button', { name: /^Editar mesa/ }).boundingBox(),
  };
  return JSON.stringify(places);
}

test.describe('the floor shows at once and does not move (#987)', () => {
  // A narrow screen: the longer "off" text and an error wrap onto more lines there.
  test('QR pay off (the longer text), on a narrow screen: its arrival moves nothing', async ({
    page,
  }) => {
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      await new Promise((done) => setTimeout(done, 2500));
      await route.fulfill({
        json: { location_id: '00000000-0000-4000-8000-000000000001', qr_pay_enabled: false },
      });
    });
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    // The screen narrows once the section is open (the menu is a side bar only when wide).
    await page.setViewportSize({ width: 420, height: 900 });
    await expect(page.getByRole('button', { name: 'Editar Salón' })).toBeVisible({ timeout: 2000 });
    // The status (2.5 s) is not in yet: the starting position is measured without it.
    await expect(page.getByRole('status').filter({ hasText: 'apagado' })).toHaveCount(0);
    const before = await spots(page);
    await expect(page.getByRole('status').filter({ hasText: 'apagado' })).toBeVisible();
    expect(await spots(page)).toBe(before);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('a QR status that fails moves nothing, nor does its retry', async ({ page }) => {
    let fail = true;
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      if (!fail) return route.fallback();
      await new Promise((done) => setTimeout(done, 2500));
      return route.fulfill({
        status: 400,
        json: {
          error: {
            code: 'bad_request',
            message: 'no',
            message_es: 'No se pudo ver el pago por QR.',
            details: [],
          },
        },
      });
    });
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    await page.setViewportSize({ width: 420, height: 900 });
    await expect(page.getByRole('button', { name: 'Editar Salón' })).toBeVisible({ timeout: 2000 });
    // The failure (2.5 s) is not in yet: the starting position is measured without it.
    await expect(page.getByRole('alert')).toHaveCount(0);
    const before = await spots(page);
    await expect(page.getByRole('alert').getByText('No se pudo ver el pago por QR.')).toBeVisible();
    expect(await spots(page)).toBe(before);
    fail = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    expect(await spots(page)).toBe(before);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('a long server error on the QR status fits the reserved line and moves nothing', async ({
    page,
  }) => {
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      await new Promise((done) => setTimeout(done, 2500));
      return route.fulfill({
        status: 400,
        json: {
          error: {
            code: 'bad_request',
            message: 'no',
            message_es:
              'No se pudo ver el pago por QR porque el servicio tardó demasiado en contestar y ' +
              'no pudimos confirmar si está encendido; revisa la conexión de la sucursal, espera ' +
              'unos minutos y vuelve a intentarlo, y si sigue igual avisa a quien lleva tu cuenta.',
            details: [],
          },
        },
      });
    });
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    await page.setViewportSize({ width: 420, height: 900 });
    await expect(page.getByRole('button', { name: 'Editar Salón' })).toBeVisible({ timeout: 2000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
    const before = await spots(page);
    await expect(page.getByRole('alert')).toBeVisible();
    // Too long for the room the line keeps: the usual text, not the server's.
    await expect(page.getByRole('alert')).toHaveText(
      'No se pudo cargar el estado de los códigos QR.',
    );
    expect(await spots(page)).toBe(before);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('while the QR answer is asked again or failed, its buttons are off, not hidden', async ({
    page,
  }) => {
    // Only the status asked after the refused write is slow, then it fails; the retry answers.
    let phase: 'first' | 'slow' | 'fail' | 'ok' = 'first';
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      if (phase === 'first' || phase === 'ok') return route.fallback();
      if (phase === 'slow') {
        phase = 'fail';
        await new Promise((done) => setTimeout(done, 1500));
      }
      return route.fulfill({
        status: 400,
        json: {
          error: {
            code: 'bad_request',
            message: 'no',
            message_es: 'No se pudo ver el pago por QR.',
            details: [],
          },
        },
      });
    });
    await page.route('**/v1/locations/*/tables/*/pay-token', (route) =>
      route.request().method() !== 'POST'
        ? route.fallback()
        : route.fulfill({
            status: 409,
            json: {
              error: {
                code: 'conflict',
                message: 'changed',
                message_es: 'Esto cambió mientras lo mirabas.',
                details: [],
              },
            },
          }),
    );
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    const opener = page.getByRole('button', { name: /^Código QR de mesa/ });
    const print = page.getByRole('button', { name: 'Imprimir códigos' });
    await expect(print).toBeEnabled();
    await opener.first().click();
    phase = 'slow';
    await page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    // Being asked again (slow): the buttons are there and cannot be tapped.
    const failure = page.getByRole('alert').getByText('No se pudo ver el pago por QR.');
    await expect(page.getByText('Esto cambió mientras lo mirabas.')).toBeVisible();
    // The status call is held for 1.5 s: here it has not failed yet, so "off" is not "off
    // because it failed". Short waits only, so a late disabling cannot pass for this one.
    await expect(print).toBeVisible({ timeout: 300 });
    await expect(print).toBeDisabled({ timeout: 300 });
    await expect(opener.last()).toBeDisabled({ timeout: 300 });
    await expect(
      page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }),
    ).toBeDisabled({ timeout: 300 });
    await expect(failure).toHaveCount(0);
    // The answer failed: still off, next to the retry.
    await expect(failure).toBeVisible();
    await expect(print).toBeDisabled();
    await expect(opener.last()).toBeDisabled();
    // The retry answers: on again.
    phase = 'ok';
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(print).toBeEnabled();
    await expect(opener.last()).toBeEnabled();
    // The button the refused write was made from is back under the keyboard, not the page.
    await expect(
      page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }),
    ).toBeFocused();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('closing a table QR panel while the status is asked again gives its button the keyboard back', async ({
    page,
  }) => {
    let phase: 'first' | 'slow' | 'ok' = 'first';
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      if (phase !== 'slow') return route.fallback();
      phase = 'ok';
      await new Promise((done) => setTimeout(done, 1500));
      return route.fallback();
    });
    await page.route('**/v1/locations/*/tables/*/pay-token', (route) =>
      route.request().method() !== 'POST'
        ? route.fallback()
        : route.fulfill({
            status: 409,
            json: {
              error: {
                code: 'conflict',
                message: 'changed',
                message_es: 'Esto cambió mientras lo mirabas.',
                details: [],
              },
            },
          }),
    );
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    const opener = page.getByRole('button', { name: /^Código QR de mesa/ }).first();
    await expect(opener).toBeEnabled();
    await opener.click();
    phase = 'slow';
    await page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    await expect(page.getByText('Esto cambió mientras lo mirabas.')).toBeVisible();
    // The status is being asked again; the open table's own button still closes its panel, and
    // the other tables' buttons are off.
    await expect(page.getByRole('button', { name: 'Imprimir códigos' })).toBeDisabled({
      timeout: 300,
    });
    await opener.focus();
    await opener.press('Enter');
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    // Off while the status is asked again, then the keyboard is back on it, not on the page.
    await expect(opener).toBeDisabled({ timeout: 300 });
    await expect(opener).toBeEnabled();
    await expect(opener).toBeFocused();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('a slow QR status does not hold the list back, and its arrival moves nothing', async ({
    page,
  }) => {
    let answered: () => void = () => undefined;
    const arrived = new Promise<void>((done) => {
      answered = done;
    });
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      await new Promise((done) => setTimeout(done, 4000));
      const answer = await route.fetch();
      await route.fulfill({ response: answer });
      answered();
    });
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    // Well before the 4 s of the status.
    await expect(page.getByRole('button', { name: 'Editar Salón' })).toBeVisible({ timeout: 2000 });
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toHaveCount(0);
    const before = await spots(page);
    await arrived;
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    expect(await spots(page)).toBe(before);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('switching location shows its list at once, and the status arrives without a shift', async ({
    page,
  }) => {
    await openTwoPlaces(page);
    let answered: () => void = () => undefined;
    const arrived = new Promise<void>((done) => {
      answered = done;
    });
    await page.route(`**/v1/locations/${second}/qr-pay`, async (route) => {
      await new Promise((done) => setTimeout(done, 4000));
      await route.fulfill({ json: { location_id: second, qr_pay_enabled: true } });
      answered();
    });
    await page.route(`**/v1/locations/${second}/pay-tokens*`, async (route) => {
      await route.fulfill({ json: { items: [], next_cursor: null } });
    });
    await page.getByLabel('Sucursal', { exact: true }).selectOption({ label: 'Polanco' });
    const empty = page.getByText('Todavía no hay áreas.');
    await expect(empty).toBeVisible({ timeout: 2000 });
    const before = await empty.boundingBox();
    await arrived;
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    expect(await empty.boundingBox()).toEqual(before);
  });

  test('a QR reload after a 404 or 409 keeps the list where it was', async ({ page }) => {
    // Only the status asked again after the refused write is slow (the first load, which in
    // development asks twice, is not).
    let slow = false;
    let answered: () => void = () => undefined;
    const reloaded = new Promise<void>((done) => {
      answered = done;
    });
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      if (!slow) return route.fallback();
      await new Promise((done) => setTimeout(done, 1500));
      const answer = await route.fetch();
      await route.fulfill({ response: answer });
      answered();
      return undefined;
    });
    await page.route('**/v1/locations/*/tables/*/pay-token', (route) =>
      route.request().method() !== 'POST'
        ? route.fallback()
        : route.fulfill({
            status: 409,
            json: {
              error: {
                code: 'conflict',
                message: 'changed',
                message_es: 'Esto cambió mientras lo mirabas.',
                details: [],
              },
            },
          }),
    );
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    await page
      .getByRole('button', { name: /^Código QR de mesa/ })
      .first()
      .click();
    slow = true;
    await page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    // The note above the list is in; the status is being asked again (slowly).
    await expect(
      page.getByRole('alert').getByText('Esto cambió mientras lo mirabas.'),
    ).toBeVisible();
    const during = await spots(page);
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    await reloaded;
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    expect(await spots(page)).toBe(during);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});

test.describe('the floor does not move under a tap (#973)', () => {
  test('the list shows once the QR status is known, so nothing above it appears later', async ({
    page,
  }) => {
    // The QR status and the print button above the list come from calls of their own. Slow
    // them down: a list that showed first would be pushed down when they arrived, and a tap
    // that landed meanwhile (Playwright's click, a finger) was lost.
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      await new Promise((done) => setTimeout(done, 1500));
      return route.fallback();
    });
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    const edit = page.getByRole('button', { name: 'Editar Salón' });
    await expect(edit).toBeVisible({ timeout: 10_000 });
    const before = await edit.boundingBox();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    const after = await edit.boundingBox();
    expect(after?.y).toBe(before?.y);
  });

  test('switching location waits for that location’s QR status too', async ({ page }) => {
    await openTwoPlaces(page);
    // Only the second location's status is slow.
    await page.route(`**/v1/locations/${second}/qr-pay`, async (route) => {
      await new Promise((done) => setTimeout(done, 1500));
      await route.fulfill({ json: { location_id: second, qr_pay_enabled: true } });
    });
    await page.route(`**/v1/locations/${second}/pay-tokens*`, async (route) => {
      await route.fulfill({ json: { items: [], next_cursor: null } });
    });
    await page.getByLabel('Sucursal', { exact: true }).selectOption({ label: 'Polanco' });
    const empty = page.getByText('Todavía no hay áreas.');
    await expect(empty).toBeVisible({ timeout: 10_000 });
    const before = await empty.boundingBox();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    const after = await empty.boundingBox();
    expect(after?.y).toBe(before?.y);
  });

  test('going to another location and straight back waits for the status again', async ({
    page,
  }) => {
    await openTwoPlaces(page);
    // From now on every status is slow, and the second place answers its own.
    await page.route('**/v1/locations/*/qr-pay', async (route) => {
      await new Promise((done) => setTimeout(done, 1500));
      return route.fallback();
    });
    await page.route(`**/v1/locations/${second}/pay-tokens*`, async (route) => {
      await route.fulfill({ json: { items: [], next_cursor: null } });
    });
    // The second place answers later than the manager comes back (its answer must be ignored).
    await page.route(`**/v1/locations/${second}/qr-pay`, async (route) => {
      await new Promise((done) => setTimeout(done, 4000));
      await route.fulfill({ json: { location_id: second, qr_pay_enabled: true } });
    });
    const picker = page.getByLabel('Sucursal', { exact: true });
    await picker.selectOption({ label: 'Polanco' });
    await picker.selectOption({ label: 'Centro' });
    const edit = page.getByRole('button', { name: 'Editar Salón' });
    await expect(edit).toBeVisible({ timeout: 10_000 });
    const before = await edit.boundingBox();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    const after = await edit.boundingBox();
    expect(after?.y).toBe(before?.y);
  });
});

/**
 * The keyboard goes back to the button a question or a refused write was made from (#1008). The
 * mock keeps the codes it makes, shared by every test, so each test works on a table of its own.
 * `table-qr.spec.ts` takes 2, 5 and T2 in Chromium and 3, 6 and T3 in Firefox, and the guest tests
 * hold 1 and 4: each browser here takes the other browser's three (a run has one browser) and T1.
 */
test.describe('the QR panel gives the keyboard back (#1013)', () => {
  const make = /^(Generar código|Generar uno nuevo)$/;
  const own = (project: string, n: 0 | 1 | 2 | 3) =>
    (project === 'firefox' ? ['2', '5', 'T2', 'T1'] : ['3', '6', 'T3', 'T1'])[n] ?? '';

  async function openQr(page: Page, label: string) {
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    const opener = page.getByRole('button', { name: `Código QR de mesa ${label}`, exact: true });
    await expect(opener).toBeEnabled();
    await opener.click();
    return opener;
  }

  /** The table has a live code: made now, so the panel offers "Generar uno nuevo" and "Desactivar". */
  async function withLiveCode(page: Page, label: string) {
    const opener = await openQr(page, label);
    await page.getByRole('button', { name: make }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    await expect(page.getByRole('button', { name: 'Desactivar código' })).toBeVisible();
    return opener;
  }

  test('Cancelar on the "generar uno nuevo" question gives its button the keyboard back', async ({
    page,
  }, info) => {
    await withLiveCode(page, own(info.project.name, 0));
    await page.getByRole('button', { name: 'Generar uno nuevo' }).click();
    await expect(page.getByRole('button', { name: 'Sí, generar uno nuevo' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('button', { name: 'Generar uno nuevo' })).toBeFocused();
  });

  test('Cancelar on the "desactivar" question gives its button the keyboard back', async ({
    page,
  }, info) => {
    await withLiveCode(page, own(info.project.name, 1));
    await page.getByRole('button', { name: 'Desactivar código' }).click();
    await expect(page.getByRole('button', { name: 'Sí, desactivar' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('button', { name: 'Desactivar código' })).toBeFocused();
  });

  test('after a desactivar the panel closes and its table button has the keyboard', async ({
    page,
  }, info) => {
    const opener = await withLiveCode(page, own(info.project.name, 2));
    await page.getByRole('button', { name: 'Desactivar código' }).click();
    await page.getByRole('button', { name: 'Sí, desactivar' }).click();
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    await expect(opener).toBeFocused();
  });

  test('Cancelar on the "Imprimir códigos" question, and a refused print, give its button the keyboard back', async ({
    page,
  }, info) => {
    await withLiveCode(page, own(info.project.name, 3));
    // A new page forgets the code it showed, so the table now needs a new one to be printed.
    await page.reload();
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
    const print = page.getByRole('button', { name: 'Imprimir códigos' });
    await expect(print).toBeEnabled();
    await print.click();
    await expect(page.getByRole('button', { name: 'Sí, continuar' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(print).toBeFocused();

    // Asked again, and the server refuses the new codes: the button gets the keyboard back
    // once the status answers.
    await page.route('**/v1/locations/*/tables/*/pay-token', (route) =>
      route.request().method() !== 'POST'
        ? route.fallback()
        : route.fulfill({
            status: 409,
            json: {
              error: {
                code: 'conflict',
                message: 'changed',
                message_es: 'Esto cambió mientras lo mirabas.',
                details: [],
              },
            },
          }),
    );
    await print.click();
    await page.getByRole('button', { name: 'Sí, continuar' }).click();
    await expect(page.getByText('Esto cambió mientras lo mirabas.')).toBeVisible();
    await expect(print).toBeEnabled();
    await expect(print).toBeFocused();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});
