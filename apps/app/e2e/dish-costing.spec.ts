import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * The dish costing screens (#191), against the mock. The mock's costing answers are fixed and
 * read-only, so these tests share them safely: 40 dishes, 12 above the 30 % target, many with no
 * recipe (no cost). "Alambre de res" leaves the most ($63.64).
 */

/** "Costos" is in the bar or rail; on a phone it sits behind "Más". */
async function goCosting(page: Page): Promise<void> {
  const direct = navigation(page).getByRole('button', { name: 'Costos' });
  if ((await direct.count()) > 0) {
    await direct.click();
    return;
  }
  await navigation(page).getByRole('button', { name: 'Más' }).click();
  await page
    .getByRole('dialog', { name: 'Más secciones' })
    .getByRole('button', { name: 'Costos' })
    .click();
}

async function openCosting(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await goCosting(page);
  await expect(page.getByText('Calculando los costos…')).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Costo de cada platillo' })).toBeVisible();
}

const rows = (page: Page) =>
  page.getByRole('list', { name: 'Costo de cada platillo' }).getByRole('listitem');
const rowOf = (page: Page, name: string) =>
  rows(page).filter({ has: page.locator('.costing-name', { hasText: name }) });

test.describe('dish costing (#191)', () => {
  test('lists the dishes by what they leave, the costed ones first, with the API numbers', async ({
    page,
  }) => {
    await openCosting(page);
    const names = await page.locator('.costing-name').allInnerTexts();
    expect(names.slice(0, 3)).toEqual([
      'Alambre de res',
      'Tacos campechanos (orden de 3)',
      'Gringa de pastor',
    ]);
    const first = rows(page).first();
    await expect(first).toContainText('$145.00');
    await expect(first).toContainText('$61.36');
    await expect(first).toContainText('49.1 %');
    await expect(first).toContainText('$63.64');
    // The ones with no cost come last, marked with words.
    await expect(rows(page).last()).toContainText('Sin costo');
    await expect(rowOf(page, 'Tacos de cabeza')).toContainText('Sin costo');
  });

  test('marks a dish above its target food cost, and only those can be listed', async ({
    page,
  }) => {
    await openCosting(page);
    await expect(rowOf(page, 'Alambre de res')).toContainText('Arriba del objetivo');
    await expect(rowOf(page, 'Agua de jamaica')).not.toContainText('Arriba del objetivo');
    await page.getByLabel('Solo los que pasan del objetivo').check();
    await expect(rows(page)).toHaveCount(12);
    await expect(page.getByText('12 de 40 platillos')).toBeVisible();
    for (const row of await rows(page).all())
      await expect(row).toContainText('Arriba del objetivo');
  });

  test('searches without caring for accents, and sorts', async ({ page }) => {
    await openCosting(page);
    await page.getByLabel('Buscar platillo').fill('VOLCAN');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Volcán de pastor');
    await page.getByLabel('Buscar platillo').fill('zzz');
    await expect(page.getByText('Ningún platillo coincide con lo que buscas.')).toBeVisible();
    await page.getByLabel('Buscar platillo').fill('');
    await page.getByLabel('Ordenar por').selectOption({ label: 'Costo % más alto' });
    await expect(rows(page).first()).toContainText('Coca-Cola');
    await page.getByLabel('Ordenar por').selectOption({ label: 'Nombre' });
    await expect(rows(page).first()).toContainText('Agua de horchata');
  });

  test('the table view shows every column for people who think in a spreadsheet', async ({
    page,
  }) => {
    await openCosting(page);
    await page.getByRole('button', { name: 'Tabla', exact: true }).click();
    const table = page.getByRole('table', { name: /./ }).or(page.locator('table.costing-table'));
    for (const col of ['Platillo', 'Costo %', 'Objetivo %', 'Margen', 'Precio sugerido']) {
      await expect(table.getByRole('columnheader', { name: col, exact: true })).toBeVisible();
    }
    const row = table.getByRole('row').filter({ hasText: 'Torta de pastor' });
    await expect(row).toContainText('$126.00');
    await expect(row).toContainText('50 %');
  });

  test('a dish opens to where its cost comes from, with the price history', async ({ page }) => {
    await openCosting(page);
    await rowOf(page, 'Gringa de pastor').getByRole('button').click();
    await expect(page.getByRole('heading', { name: 'Gringa de pastor' })).toBeFocused();
    await expect(page.getByText('Para llegar al objetivo, véndelo en $115.00.')).toBeVisible();
    const parts = page.getByRole('region', { name: 'Ingredientes del platillo' });
    await expect(parts.getByRole('row').nth(1)).toContainText('%');
    expect(await parts.getByRole('row').count()).toBeGreaterThan(2);
    await expect(page.getByText(/^Precios de /).first()).toBeVisible();
    await expect(page.getByText('Compra').first()).toBeVisible();
    await page.getByRole('button', { name: 'Volver a la lista' }).click();
    await expect(rowOf(page, 'Gringa de pastor')).toBeVisible();
    // The keyboard goes back to the dish just closed, not to the top of the page.
    await expect(rowOf(page, 'Gringa de pastor').getByRole('button')).toBeFocused();
  });

  test('a dish already at its target is not told to raise its price', async ({ page }) => {
    // A real API may send a suggested price for any dish: only one above target is offered it.
    await page.route(
      (url) => /^\/v1\/costing\/dishes\/[^/]+$/.test(url.pathname),
      async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as Record<string, unknown>;
        await route.fulfill({
          response: answer,
          json: { ...body, over_target: false, suggested_price: 9900 },
        });
      },
    );
    await openCosting(page);
    await rowOf(page, 'Gringa de pastor').getByRole('button').click();
    await expect(page.getByText('Con el precio actual ya cumple el objetivo.')).toBeVisible();
    await expect(page.getByText(/véndelo en/)).toHaveCount(0);
  });

  test("another place's costs are never shown under the place just picked", async ({ page }) => {
    // Two places: the mock's, and a copy of it. The copy's costs are held back.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let secondId = '';
    await page.route(
      (url) => url.pathname === '/v1/locations',
      async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: Record<string, unknown>[] };
        const first = body.items[0] ?? {};
        secondId = '00000000-0000-4000-8000-0000000000b2';
        body.items.push({ ...first, id: secondId, name: 'Sucursal Norte' });
        await route.fulfill({ response: answer, json: body });
      },
    );
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      async (route) => {
        if (new URL(route.request().url()).searchParams.get('location_id') === secondId) {
          await held;
        }
        await route.fallback();
      },
    );
    await openCosting(page);
    await page.getByLabel('Sucursal').selectOption({ label: 'Sucursal Norte' });
    await expect(page.getByText('Calculando los costos…')).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
    release();
    await expect(rows(page).first()).toBeVisible();
  });

  test('a failed read says so and can be retried', async ({ page }) => {
    let fail = true;
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      (route) => {
        if (!fail) return route.fallback();
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      },
    );
    await signInDemo(page, 'dueño');
    await goCosting(page);
    await expect(page.getByRole('alert')).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(rows(page).first()).toBeVisible();
  });

  test('works on a phone: no sideways scroll, and no accessibility violations', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openCosting(page);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const list = await new AxeBuilder({ page }).analyze();
    expect(list.violations).toEqual([]);
    await page.getByRole('button', { name: 'Tabla', exact: true }).click();
    const table = await new AxeBuilder({ page }).analyze();
    expect(table.violations).toEqual([]);
  });
});
