import { AxeBuilder } from '@axe-core/playwright';
import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { animationsEnded, signInDemo, openPlace } from './shell-helpers';

/**
 * The manager sets up the floor and the stations (#159), against the mock API. The mock does
 * not remember what is written to it (a create echoes, an update answers with the change), so
 * these tests check what the screen shows from each answer and what it sent.
 */

async function openSection(page: Page, section: string): Promise<void> {
  await signInDemo(page, 'gerente');
  await openPlace(page, section);
  await expect(page.getByRole('heading', { name: section, level: 1 })).toBeVisible();
}

const area = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
/** A table on the floor, and the panel it opens (#2071). */
const tile = (of: Page | Locator, label: string) =>
  of.getByRole('button', { name: new RegExp(`^Mesa ${label}( |$)`) });
const panel = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const tiles = (of: Locator) => of.locator('.table-tile:not(.table-tile-new)');
const saveIn = (of: Locator) => of.getByRole('button', { name: 'Guardar', exact: true });

const areaNames = (page: Page) => page.getByRole('heading', { level: 2 }).allInnerTexts();

test.describe('areas and tables (#159)', () => {
  test.beforeEach(async ({ page }) => {
    await openSection(page, 'Salón y mesas');
    await expect(page.getByText('Cargando el salón…')).toHaveCount(0);
  });

  test('shows the areas in order, each with its tables and seats', async ({ page }) => {
    expect(await areaNames(page)).toEqual(['Salón', 'Terraza']);
    const salon = area(page, 'Salón');
    await expect(tiles(salon)).toHaveCount(6);
    await expect(salon).toContainText('6 mesas');
    await expect(tile(salon, '1')).toContainText('4 lugares');
    await expect(tiles(area(page, 'Terraza')).first()).toContainText('T1');
  });

  test('renames an area, asking nothing it can know itself', async ({ page }) => {
    await page.getByRole('button', { name: 'Editar Salón' }).click();
    const form = panel(page, 'Editar Salón');
    const name = form.getByLabel('Nombre del área');
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('Salón');
    await name.fill('   ');
    await saveIn(form).click();
    await expect(form.getByText('Escribe un nombre de hasta 120 caracteres.')).toBeVisible();

    const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/areas/'));
    await name.fill('Salón principal');
    await saveIn(form).click();
    const body = (await sent).postDataJSON() as { name: string; version: number };
    expect(body).toMatchObject({ name: 'Salón principal', version: 1 });
    await expect(page.getByText('Área “Salón principal” guardada.')).toBeVisible();
    await expect(form).toHaveCount(0);
    expect(await areaNames(page)).toEqual(['Salón principal', 'Terraza']);
    // Focus returns to where the manager was.
    await expect(page.getByRole('button', { name: 'Editar Salón principal' })).toBeFocused();
  });

  test('adds an area, last in the list; a double tap adds one', async ({ page }) => {
    const sent: { name: string; sort_order: number }[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/areas'))
        sent.push(r.postDataJSON() as { name: string; sort_order: number });
    });
    await page.getByRole('button', { name: 'Agregar área' }).click();
    const form = panel(page, 'Agregar área');
    await form.getByLabel('Nombre del área').fill('Patio');
    await form.getByRole('button', { name: 'Agregar área' }).dblclick();
    await expect(page.getByText('Área “Patio” agregada.')).toBeVisible();
    await expect(form).toHaveCount(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: 'Patio', sort_order: 3 });
    expect(await areaNames(page)).toEqual(['Salón', 'Terraza', 'Patio']);
  });

  test('adds a table with its seats, and refuses a label the place already has', async ({
    page,
  }) => {
    const salon = area(page, 'Salón');
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') posts.push(r.url());
    });
    await salon.getByRole('button', { name: 'Agregar mesa' }).click();
    const form = panel(page, 'Agregar mesa');
    const add = form.getByRole('button', { name: 'Agregar mesa' });
    // "1" exists already: refused here, before asking the server.
    await form.getByLabel('Número o nombre de la mesa').fill('1');
    await add.click();
    await expect(
      form.getByText('Ya hay una mesa “1” en esta sucursal. Usa otro número o nombre.'),
    ).toBeVisible();
    // Seats that are not a whole number.
    await form.getByLabel('Número o nombre de la mesa').fill('9');
    await form.getByLabel('Lugares (opcional)').fill('dos');
    await add.click();
    await expect(
      form.getByText('Los lugares son un número entero de 1 a 999, o déjalo vacío.'),
    ).toBeVisible();
    expect(posts).toEqual([]);

    const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/tables'));
    await form.getByLabel('Lugares (opcional)').fill('6');
    await add.click();
    const body = (await sent).postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ label: '9', seats: 6, sort_order: 7 });
    await expect(page.getByText('Mesa “9” agregada.')).toBeVisible();
    await expect(tiles(salon).last()).toContainText('9');
    await expect(tiles(salon).last()).toContainText('6 lugares');
  });

  test('edits a table', async ({ page }) => {
    const terraza = area(page, 'Terraza');
    await tile(terraza, 'T2').click();
    const form = panel(page, 'Mesa T2');
    await form.getByLabel('Número o nombre de la mesa').fill('T2 bis');
    await form.getByLabel('Lugares (opcional)').fill('');
    const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/tables/'));
    await saveIn(form).click();
    // Emptying the seats sends a null, which clears them on the server.
    expect((await sent).postDataJSON()).toMatchObject({ label: 'T2 bis', seats: null });
    await expect(page.getByText('Mesa “T2 bis” guardada.')).toBeVisible();
    await expect(tiles(terraza).nth(1)).toContainText('T2 bis');
    await expect(tiles(terraza).nth(1)).not.toContainText('lugares');
    await expect(tile(terraza, 'T2 bis')).toBeFocused();
  });

  test('archiving asks first; Escape and Cancelar keep the table', async ({ page }) => {
    const terraza = area(page, 'Terraza');
    await tile(terraza, 'T3').click();
    const form = panel(page, 'Mesa T3');
    const archive = form.getByRole('button', { name: 'Archivar mesa' });
    await archive.click();
    await expect(form.getByText('¿Archivar la mesa “T3”?')).toBeVisible();
    await expect(form.getByRole('button', { name: 'Cancelar' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(archive).toBeFocused();
    await archive.click();
    await form.getByRole('button', { name: 'Cancelar' }).click();
    await expect(tiles(terraza)).toHaveCount(3);

    await archive.click();
    const sent = page.waitForRequest((r) => r.method() === 'DELETE');
    await form.getByRole('button', { name: 'Sí, archivar' }).click();
    expect((await sent).url()).toContain('/tables/');
    await expect(page.getByText('Mesa “T3” archivada.')).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(tiles(terraza)).toHaveCount(2);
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
    await page.getByRole('button', { name: 'Agregar área' }).click();
    const form = panel(page, 'Agregar área');
    const add = form.getByRole('button', { name: 'Agregar área' });
    await form.getByLabel('Nombre del área').fill('Patio');
    await add.click();
    await expect(
      form.getByText('No sabemos si se guardó. Revisa tu conexión e intenta de nuevo.'),
    ).toBeVisible();
    // Nobody knows if it is stored: nothing else is typed over it.
    await expect(form.getByLabel('Nombre del área')).toBeDisabled();
    await add.click();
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
    await tile(page, 'T3').click();
    const form = panel(page, 'Mesa T3');
    await form.getByRole('button', { name: 'Archivar mesa' }).click();
    await form.getByRole('button', { name: 'Sí, archivar' }).click();
    // In the panel, over the page, and the table stays (C3 of #2071).
    await expect(
      form.getByRole('alert').filter({ hasText: 'Esta mesa tiene una cuenta abierta.' }),
    ).toBeVisible();
    await expect(tiles(area(page, 'Terraza'))).toHaveCount(3);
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
    await page.getByRole('button', { name: 'Editar Salón' }).click();
    const form = panel(page, 'Editar Salón');
    await form.getByLabel('Nombre del área').fill('Salón nuevo');
    await saveIn(form).click();
    await expect(
      form.getByText('Esta área cambió desde que la viste. Revísala otra vez.'),
    ).toBeVisible();
    await expect(form.getByLabel('Nombre del área')).toHaveValue('Salón nuevo');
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
    await tile(page, '3').click();
    await panel(page, 'Mesa 3').getByRole('button', { name: 'Bajar' }).click();
    // A 5xx may have come after the write: nobody knows, and the list is read again.
    await expect(
      panel(page, 'Mesa 3').getByRole('alert').filter({ hasText: 'No sabemos si se movió.' }),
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
    await page.getByRole('button', { name: 'Editar Salón' }).click();
    const form = panel(page, 'Editar Salón');
    await form.getByLabel('Nombre del área').fill('Otro nombre');
    await saveIn(form).click();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible();
    await expect(page.getByText('Salón', { exact: true })).toHaveCount(0);
  });

  test('Escape does not close a form while it is saving', async ({ page }) => {
    await page.route('**/v1/floor/areas/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await new Promise((done) => setTimeout(done, 700));
      return route.fallback();
    });
    await page.getByRole('button', { name: 'Editar Salón' }).click();
    const form = panel(page, 'Editar Salón');
    await form.getByLabel('Nombre del área').fill('Salón dos');
    await saveIn(form).click();
    await page.keyboard.press('Escape');
    await expect(form.getByLabel('Nombre del área')).toBeVisible();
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

  test('a table moves one place at a time from its panel, and the keyboard stays on the button', async ({
    page,
  }) => {
    const labels = () => tiles(area(page, 'Salón')).locator('b').allTextContents();
    await tile(page, '2').click();
    const down = panel(page, 'Mesa 2').getByRole('button', { name: 'Bajar' });
    await down.focus();
    await page.keyboard.press('Enter');
    await expect.poll(labels).toEqual(['Mesa 1', 'Mesa 3', 'Mesa 2', 'Mesa 4', 'Mesa 5', 'Mesa 6']);
    await expect(down).toBeFocused();
    await expect(down).toBeEnabled();
    await page.keyboard.press('Enter');
    await expect.poll(labels).toEqual(['Mesa 1', 'Mesa 3', 'Mesa 4', 'Mesa 2', 'Mesa 5', 'Mesa 6']);
    await expect(down).toBeFocused();
  });

  test('an area that moves on a small screen keeps its arrow in view', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 360 });
    const arrow = page.getByRole('button', { name: 'Subir Terraza' });
    await arrow.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Área “Terraza” movida.')).toBeVisible();
    // It is the first one now: the focus goes to the arrow that still has a place to go.
    const other = page.getByRole('button', { name: 'Bajar Terraza' });
    await expect(other).toBeFocused();
    await expect(other).toBeInViewport({ ratio: 1 });
  });

  test('has no accessibility violations', async ({ page }) => {
    await page.getByRole('button', { name: 'Archivar Salón' }).click();
    await tile(page, 'T1').click();
    await panel(page, 'Mesa T1').getByRole('button', { name: 'Archivar mesa' }).click();
    await animationsEnded(page);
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
    await page.getByRole('button', { name: 'Agregar estación' }).click();
    const form = panel(page, 'Agregar estación');
    await form.getByLabel('Nombre de la estación').fill('Parrilla');
    await form.getByLabel('Tipo').selectOption('other');
    await form.getByRole('button', { name: 'Agregar estación' }).click();
    expect((await created).postDataJSON() as Record<string, unknown>).toMatchObject({
      name: 'Parrilla',
      kind: 'other',
    });
    await expect(page.getByText('Estación “Parrilla” agregada.')).toBeVisible();
    await expect(page.locator('.tablet-row', { hasText: 'Parrilla' })).toContainText('Otra');

    const cocina = page.locator('.tablet-row', { hasText: 'Cocina' });
    await cocina.getByRole('button', { name: 'Editar Cocina' }).click();
    await panel(page, 'Editar Cocina').getByLabel('Nombre de la estación').fill('Cocina caliente');
    await saveIn(panel(page, 'Editar Cocina')).click();
    await expect(page.getByText('Estación “Cocina caliente” guardada.')).toBeVisible();

    const barra = page.locator('.tablet-row', { hasText: 'Barra' });
    await barra.getByRole('button', { name: 'Archivar Barra' }).click();
    await expect(barra.getByText('¿Archivar la estación “Barra”?')).toBeVisible();
    await barra.getByRole('button', { name: 'Sí, archivar' }).click();
    await expect(page.getByText('Estación “Barra” archivada.')).toBeVisible();
    await expect(page.locator('.tablet-row', { hasText: 'Barra' })).toHaveCount(0);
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
  await openPlace(page, 'Salón y mesas');
  await expect(page.getByRole('button', { name: 'Editar Salón' })).toBeVisible();
}

/** Where the area's and the first table's buttons are: what a tap would hit. */
async function spots(page: Page) {
  await animationsEnded(page);
  const places = {
    area: await page.getByRole('button', { name: 'Editar Salón' }).boundingBox(),
    table: await tile(page, '1').boundingBox(),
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
    await openPlace(page, 'Salón y mesas');
    // The screen narrows once the section is open.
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
    await openPlace(page, 'Salón y mesas');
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
    await openPlace(page, 'Salón y mesas');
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
    await openPlace(page, 'Salón y mesas');
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    const form = panel(page, 'Mesa T2');
    const print = page.getByRole('button', { name: 'Imprimir códigos' });
    await expect(print).toBeEnabled();
    await tile(page, 'T2').click();
    phase = 'slow';
    await page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    // Being asked again (slow): the buttons are there and cannot be tapped.
    const failure = form.getByRole('alert').getByText('No se pudo ver el pago por QR.');
    await expect(page.getByText('Esto cambió mientras lo mirabas.')).toBeVisible();
    // The status call is held for 1.5 s: here it has not failed yet, so "off" is not "off
    // because it failed". Short waits only, so a late disabling cannot pass for this one.
    await expect(print).toBeVisible({ timeout: 300 });
    await expect(print).toBeDisabled({ timeout: 300 });
    await expect(
      page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }),
    ).toBeDisabled({ timeout: 300 });
    await expect(failure).toHaveCount(0);
    // The answer failed: still off, next to the retry.
    await expect(failure).toBeVisible();
    await expect(print).toBeDisabled();
    // The retry answers: on again.
    phase = 'ok';
    await form.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(print).toBeEnabled();
    // The button the refused write was made from is back under the keyboard, not the page.
    await expect(
      page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }),
    ).toBeFocused();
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
    await openPlace(page, 'Salón y mesas');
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
    await openPlace(page, 'Salón y mesas');
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    await tile(page, 'T2').click();
    slow = true;
    await page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    // The note above the list is in; the status is being asked again (slowly).
    await expect(
      panel(page, 'Mesa T2').getByRole('alert').getByText('Esto cambió mientras lo mirabas.'),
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
    await openPlace(page, 'Salón y mesas');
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
    await openPlace(page, 'Salón y mesas');
    await expect(page.getByRole('status').filter({ hasText: 'El pago por QR' })).toBeVisible();
    await tile(page, label).click();
    return panel(page, `Mesa ${label}`);
  }

  /** The table has a live code: made now, so the panel offers "Generar uno nuevo" and "Desactivar". */
  async function withLiveCode(page: Page, label: string) {
    const form = await openQr(page, label);
    await page.getByRole('button', { name: make }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    await expect(page.getByRole('button', { name: 'Desactivar código' })).toBeVisible();
    return form;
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

  test('after a desactivar the panel stays, and the button to make another has the keyboard', async ({
    page,
  }, info) => {
    const form = await withLiveCode(page, own(info.project.name, 2));
    await page.getByRole('button', { name: 'Desactivar código' }).click();
    await page.getByRole('button', { name: 'Sí, desactivar' }).click();
    await expect(form.getByRole('button', { name: 'Generar código' })).toBeFocused();
    await expect(form.getByRole('img')).toHaveCount(0);
  });

  test('Cancelar on the "Imprimir códigos" question, and a refused print, give its button the keyboard back', async ({
    page,
  }, info) => {
    await withLiveCode(page, own(info.project.name, 3));
    // A new page forgets the code it showed, so the table now needs a new one to be printed.
    await page.reload();
    await signInDemo(page, 'gerente');
    await openPlace(page, 'Salón y mesas');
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
