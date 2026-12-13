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
    await expect(salon.getByText('Escribe un nombre de hasta 120 letras.')).toBeVisible();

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
      salon.getByText('Ya hay una mesa “1” en esta sucursal. Usa otro número.'),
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
    await form.getByRole('button', { name: 'Guardar' }).click();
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
    // Salón keeps its number (1); only Terraza (2) needs a new one, so one write.
    expect(sent.map((s) => s.body.sort_order)).toEqual([0]);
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
