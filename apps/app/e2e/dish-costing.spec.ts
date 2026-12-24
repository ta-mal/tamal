import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * The dish costing screens (#191), against the mock. The mock's costing answers are fixed and
 * read-only, so these tests share them safely: 40 dishes, each against its own food-cost target
 * (dish, else category, else the restaurant's 32 %: #1236), some with no recipe (no cost). "Alambre de res" leaves the most ($63.64).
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
const search = (page: Page, text: string) =>
  page.getByRole('searchbox', { name: 'Buscar platillo' }).fill(text);
const strip = (page: Page) => page.locator('.costing-strip');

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

  test('lists the dishes furthest below their margin goal first, with profit and margin', async ({
    page,
  }) => {
    await openCosting(page);
    await expect(table(page).getByRole('columnheader')).toHaveText([
      'Platillo',
      'Precio (con IVA)',
      'Costo',
      'Ganancia bruta',
      'Margen',
    ]);
    const first = rows(page).first();
    await expect(first.locator('.costing-pill')).toHaveAttribute('data-over', 'true');
    await expect(first.locator('.costing-pill')).toContainText('▼');
    const alambre = rowOf(page, 'Alambre de res');
    await expect(alambre).toContainText('$145');
    await expect(alambre).toContainText('$61.36');
    await expect(alambre).toContainText('$63.64');
    await expect(alambre).toContainText('meta 60%'); // its own target (#1236)
    await expect(alambre.locator('.costing-pill')).toContainText('50.9%');
    await expect(alambre.locator('.costing-pill')).toContainText('abajo de su meta');
    // the ones with no cost come last: words, no figure and no colour
    const next = page.getByRole('button', { name: 'Siguiente' });
    while (await next.isEnabled()) await next.click();
    const last = rows(page).last();
    await expect(last).toContainText('sin dato');
    await expect(last.locator('.costing-pill')).toHaveCount(0);
    await search(page, 'jamaica');
    const jamaica = rowOf(page, 'Agua de jamaica').locator('.costing-pill');
    await expect(jamaica).toHaveAttribute('data-over', 'false');
    await expect(jamaica).toContainText('▲');
    await expect(jamaica).toContainText('llega a su meta');
    // the price to charge is told only in the detail
    await expect(table(page)).not.toContainText('Cóbralo');
    await expect(page.getByText(/^Ganancia bruta = precio sin IVA/)).toBeVisible();
    const tint = await first.evaluate(
      (el) => getComputedStyle(el.querySelectorAll('td')[0] ?? el).backgroundColor,
    );
    expect(tint).toBe('rgba(0, 0, 0, 0)');
  });

  test('shows under each price the price without IVA, and nothing for a dish with no price', async ({
    page,
  }) => {
    // The mock prices every dish: one of them is answered with no price.
    await page.route(
      (url) => url.pathname === '/v1/costing/dishes',
      async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as { items: Record<string, unknown>[] };
        const items = body.items.map((d) =>
          d.name === 'Alambre de res' ? { ...d, price: 0, price_net: 0 } : d,
        );
        await route.fulfill({ response: answer, json: { ...body, items } });
      },
    );
    await openCosting(page);
    await search(page, 'pastor');
    const pastor = rowOf(page, 'Tacos al pastor').getByRole('cell').first();
    await expect(pastor).toContainText('$65');
    await expect(pastor).toContainText('$56.03 sin IVA');
    await search(page, 'alambre');
    await expect(rowOf(page, 'Alambre de res')).not.toContainText('sin IVA');
    await search(page, 'pastor');
    await page.setViewportSize(PHONE);
    const card = (name: string) => cards(page).filter({ hasText: name });
    await expect(card('Tacos al pastor')).toContainText('$56.03 sin IVA');
    await search(page, 'alambre');
    await expect(card('Alambre de res')).not.toContainText('sin IVA');
  });

  test('shows percentages with at most one decimal', async ({ page }) => {
    await openCosting(page);
    const text = await table(page).innerText();
    expect(text).not.toMatch(/\d+\.\d{2,}\s?%/);
  });

  test('the header counts the dishes with a cost that reach their margin goal', async ({
    page,
  }) => {
    await openCosting(page);
    await expect(rows(page)).toHaveCount(10);
    const segment = await page.getByRole('button', { name: /^Sin receta/ }).innerText();
    const noRecipe = Number(/\d+/.exec(segment)?.[0]);
    const costed = 40 - noRecipe;
    await expect(strip(page)).toContainText(`${String(costed - 12)} de ${String(costed)}`);
    await expect(strip(page)).toContainText('platillos llegan a su meta de margen');
    await page.getByRole('button', { name: /Margen bajo/ }).click();
    await expect(rows(page)).toHaveCount(10);
    await expect(page.getByText('12 de 40 platillos')).toBeVisible();
    for (const row of await rows(page).all()) {
      await expect(row.locator('.costing-pill')).toHaveAttribute('data-over', 'true');
    }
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
    await expect(rows(page).first()).toContainText('sin dato');
    for (const row of await rows(page).all()) await expect(row).toContainText('sin dato');
    await search(page, 'cabeza');
    await expect(rowOf(page, 'Tacos de cabeza')).toBeVisible();
    await search(page, 'alambre');
    await expect(rowOf(page, 'Alambre de res')).toHaveCount(0);
  });

  test('ten dishes per page, and a filter starts again at the first (#1398)', async ({ page }) => {
    await openCosting(page);
    const pages = page.getByRole('navigation', { name: 'Páginas de platillos' });
    await expect(pages).toContainText('1–10 de 40');
    await expect(pages.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    const first = await rows(page).first().innerText();
    await pages.getByRole('button', { name: 'Siguiente' }).click();
    await expect(pages).toContainText('11–20 de 40');
    expect(await rows(page).first().innerText()).not.toBe(first);
    await page.getByRole('button', { name: /Margen bajo/ }).click();
    await expect(pages).toContainText('1–10 de 12');
    await pages.getByRole('button', { name: 'Siguiente' }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(pages.getByRole('button', { name: 'Siguiente' })).toBeDisabled();
    await search(page, 'alambre');
    await expect(pages).toHaveCount(0);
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
    // neither the list's margin column nor the detail's figures are cut off
    for (const box of [table(page), side]) {
      expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    }
    // the list is still there beside it
    await expect(rowOf(page, 'Alambre de res')).toBeVisible();
    const ways = side.getByRole('region', { name: 'Dos formas de llegar a su meta' });
    await expect(ways).toContainText('Cóbralo a $122');
    await expect(ways).toContainText('o baja su costo a $');
    await expect(side).toContainText('Meta de margen');
    await expect(side.locator('.costing-pill')).toContainText('▼');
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
    await expect(page.getByText('Con el precio actual ya llega a su meta.')).toBeVisible();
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
    // the bar at the top says the branch on screen (#1398)
    await page.getByLabel('Sucursal').selectOption({ label: 'Sucursal Norte' });
    await expect(page.locator('.shell-branch')).toContainText('Sucursal Norte');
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
    await expect(cards(page).first()).toContainText('meta 80%'); // a drink: its category's
    await expect(cards(page).first()).toContainText('▼');
    await expect(cards(page).first()).toContainText('Ganancia bruta');
    await expect(cards(page).first()).not.toContainText('Cóbralo');
    const list = await new AxeBuilder({ page }).analyze();
    expect(list.violations).toEqual([]);
    await cards(page).first().getByRole('button').click();
    await expect(page.getByRole('button', { name: 'Volver a la lista' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Dos formas de llegar a su meta' }),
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
