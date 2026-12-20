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

const LAPTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

async function openCosting(page: Page, size = LAPTOP): Promise<void> {
  await page.setViewportSize(size);
  await signInDemo(page, 'dueño');
  await goCosting(page);
  await expect(page.getByText('Calculando los costos…')).toHaveCount(0);
  await expect(table(page).or(cards(page).first())).toBeVisible();
}

/** A laptop shows a table; a phone shows cards (a list). */
const table = (page: Page) => page.getByRole('region', { name: 'Costo de cada platillo' });
const rows = (page: Page) =>
  table(page)
    .getByRole('row')
    .filter({ has: page.locator('td') });
const rowOf = (page: Page, name: string) =>
  rows(page).filter({ has: page.locator('.costing-name', { hasText: name }) });
const cards = (page: Page) =>
  page.getByRole('list', { name: 'Costo de cada platillo' }).getByRole('listitem');
const strip = (page: Page) => page.getByRole('region', { name: 'Lo más urgente' });

test.describe('dish costing (#191, #1237)', () => {
  test('is a full-width screen: pill tabs in the header and no list of sections beside it', async ({
    page,
  }) => {
    await openCosting(page);
    const tabs = page.getByRole('tablist', { name: 'Secciones de Costos' });
    await expect(tabs.getByRole('tab', { name: 'Costo por platillo' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('list', { name: 'Secciones de Costos' })).toHaveCount(0);
    await tabs.getByRole('tab', { name: 'Precios de insumos' }).click();
    await expect(page.getByText('Cómo ha cambiado el precio de cada insumo.')).toBeVisible();
    await tabs.getByRole('tab', { name: 'Costo por platillo' }).click();
    await expect(table(page)).toBeVisible();
  });

  test('the toolbar fits on one line on a laptop', async ({ page }) => {
    await openCosting(page);
    const boxes = await Promise.all(
      [
        page.getByRole('searchbox', { name: 'Buscar platillo' }),
        page.getByRole('group', { name: 'Qué platillos ver' }),
        page.getByLabel('Categoría'),
      ].map((l) => l.boundingBox()),
    );
    const tops = boxes.map((b) => Math.round((b?.y ?? 0) + (b?.height ?? 0) / 2));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(6);
  });

  test('lists the dishes most over their own target first, with the API numbers and no tint', async ({
    page,
  }) => {
    await openCosting(page);
    const first = rows(page).first();
    await expect(first).toContainText('Cóbralo a $');
    await expect(first.locator('.costing-pct-fig')).toHaveAttribute('data-over', 'true');
    // a dish over its target is told how to fix it; a dish within it is told nothing
    await expect(rowOf(page, 'Alambre de res')).toContainText('49.1%');
    await expect(rowOf(page, 'Alambre de res')).toContainText('obj. 32%');
    await expect(rowOf(page, 'Alambre de res')).toContainText('$145');
    await expect(rowOf(page, 'Alambre de res')).toContainText('$61.36');
    await expect(rowOf(page, 'Alambre de res')).toContainText('$64');
    await expect(rowOf(page, 'Agua de jamaica')).not.toContainText('Cóbralo');
    // the ones with no cost come last, marked with words, and never a whole-row colour
    await expect(rows(page).last()).toContainText('sin dato');
    const tint = await first.evaluate(
      (el) => getComputedStyle(el.querySelectorAll('td')[0] ?? el).backgroundColor,
    );
    expect(tint).toBe('rgba(0, 0, 0, 0)');
  });

  test('shows percentages with at most one decimal', async ({ page }) => {
    await openCosting(page);
    const text = await table(page).innerText();
    expect(text).not.toMatch(/\d+\.\d{2,}\s?%/);
  });

  test('the strip counts the dishes over their target and names the most urgent', async ({
    page,
  }) => {
    await openCosting(page);
    await expect(strip(page)).toContainText('12');
    await expect(strip(page)).toContainText('platillos pasan de su objetivo');
    await expect(strip(page)).toContainText('Cóbralo a $');
    await expect(strip(page)).toContainText('o baja su costo a $');
    // the strip's count is the count of rows the filter lists
    await page.getByRole('button', { name: /Pasan de su objetivo/ }).click();
    await expect(rows(page)).toHaveCount(12);
    await expect(page.getByText('12 de 40 platillos')).toBeVisible();
    for (const row of await rows(page).all()) await expect(row).toContainText('Cóbralo a $');
  });

  test('the segmented filter shows counts and lists the dishes with no recipe', async ({
    page,
  }) => {
    await openCosting(page);
    const seg = page.getByRole('group', { name: 'Qué platillos ver' });
    await expect(seg.getByRole('button', { name: /^Todos\s*40$/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await seg.getByRole('button', { name: /Sin receta/ }).click();
    await expect(rowOf(page, 'Tacos de cabeza')).toBeVisible();
    for (const row of await rows(page).all()) await expect(row).toContainText('sin dato');
    await expect(rowOf(page, 'Alambre de res')).toHaveCount(0);
  });

  test('searches without caring for accents', async ({ page }) => {
    await openCosting(page);
    await page.getByRole('searchbox', { name: 'Buscar platillo' }).fill('VOLCAN');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Volcán de pastor');
    await page.getByRole('searchbox', { name: 'Buscar platillo' }).fill('zzz');
    await expect(page.getByText('Ningún platillo coincide con lo que buscas.')).toBeVisible();
  });

  test('a dish opens beside the list on a laptop, with the two ways out and the history', async ({
    page,
  }) => {
    await openCosting(page);
    await rowOf(page, 'Gringa de pastor').getByRole('button').click();
    const side = page.locator('.costing-side');
    await expect(side.getByRole('heading', { name: 'Gringa de pastor' })).toBeFocused();
    // the list is still there beside it
    await expect(rowOf(page, 'Alambre de res')).toBeVisible();
    const ways = side.getByRole('region', { name: 'Dos formas de volver a su objetivo' });
    await expect(ways).toContainText('Cóbralo a $115');
    await expect(ways).toContainText('o baja su costo a $');
    const parts = side.getByRole('region', { name: 'Ingredientes del platillo' });
    await expect(parts.getByRole('row').nth(1)).toContainText('%');
    expect(await parts.getByRole('row').count()).toBeGreaterThan(2);
    await expect(side.getByText(/^Precios de /).first()).toBeVisible();
    await side.getByRole('button', { name: 'Cerrar detalle' }).click();
    await expect(side).toHaveCount(0);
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
    await expect(page.locator('.costing-side').getByText(/Cóbralo a/)).toHaveCount(0);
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
    await expect(table(page)).toHaveCount(0);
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

  test('works on a phone: two-line cards, no sideways scroll, detail full screen, axe clean', async ({
    page,
  }) => {
    await openCosting(page, PHONE);
    await expect(cards(page).first()).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(cards(page).first()).toContainText('Cóbralo a $');
    const list = await new AxeBuilder({ page }).analyze();
    expect(list.violations).toEqual([]);
    await cards(page).first().getByRole('button').click();
    await expect(page.getByRole('button', { name: 'Volver a la lista' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Dos formas de volver a su objetivo' }),
    ).toBeVisible();
    const detail = await new AxeBuilder({ page }).analyze();
    expect(detail.violations).toEqual([]);
    await page.getByRole('button', { name: 'Volver a la lista' }).click();
    await expect(cards(page).first()).toBeVisible();
  });

  test('is accessible on a laptop, with the detail open too', async ({ page }) => {
    await openCosting(page);
    const list = await new AxeBuilder({ page }).analyze();
    expect(list.violations).toEqual([]);
    await rows(page).first().getByRole('button').click();
    await expect(page.locator('.costing-side').getByRole('heading', { level: 2 })).toBeFocused();
    const open = await new AxeBuilder({ page }).analyze();
    expect(open.violations).toEqual([]);
  });
});
