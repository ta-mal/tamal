import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './scoped';
import { signInDemo, openPlace } from './shell-helpers';

/**
 * Conteos (#208), against the mock API, with a storeroom of its own per test (`scoped.ts`): the
 * demo's count of 1 December found 2 kg of bistec missing ($420), the one before, on 24 November,
 * $238 of bistec and cheese.
 */
const missing = (page: Page) =>
  page.getByRole('list', { name: 'Lo que faltó, primero lo que más dinero es' });
const picker = (page: Page) => page.getByLabel('Ver el conteo del');
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
/** The demo's year: a count of another year is named with it ("1 dic 2026" once 2027 came). */
const inDemoYear = (page: Page) => page.clock.setFixedTime(new Date('2026-12-20T12:00:00-06:00'));

async function openCounts(page: Page, who: 'gerente' | 'dueño' = 'dueño'): Promise<void> {
  await signInDemo(page, who);
  await openPlace(page, 'Inventario');
  await click(page, 'Conteos');
}

/** Contar, one ingredient in kilos, and save. */
async function count(page: Page, name: string, qty: string): Promise<void> {
  await click(page, 'Contar');
  await page.getByLabel(`¿Cuánto hay de ${name}? En kg`).fill(qty);
  await click(page, 'Revisar conteo');
  await click(page, 'Guardar conteo');
  await expect(page.getByText(/^Conteo guardado/).first()).toBeVisible();
}

for (const [device, width, height] of [
  ['laptop', 1280, 850],
  ['phone', 390, 844],
] as const) {
  test.describe(`Conteos (#208), ${device}`, () => {
    test.use({ viewport: { width, height } });

    // #1517: the window rose 60 px as it opened. Playwright can find the button "stable" in its
    // first frame on a slow runner, press it there, and the release lands on a button that has
    // moved: no click, no save, no notice. The window must be where it stays from its first frame.
    test('the review window does not move as it opens, so a tap on its button lands', async ({
      page,
    }) => {
      await openCounts(page);
      await click(page, 'Contar');
      await page.getByLabel('¿Cuánto hay de Aguacate Hass? En kg').fill('0.5');
      const tops = page.evaluate(
        () =>
          new Promise<number[]>((done) => {
            const seen: number[] = [];
            const give_up = performance.now() + 5_000;
            let first = 0;
            const look = () => {
              const button = document.querySelector('dialog[open] button[type=submit]');
              const now = performance.now();
              if (button !== null) {
                first ||= now;
                seen.push(button.getBoundingClientRect().top);
              }
              if ((first > 0 && now - first > 700) || now > give_up) done(seen);
              else requestAnimationFrame(look);
            };
            look();
          }),
      );
      await click(page, 'Revisar conteo');
      const seen = await tops;
      expect(seen.length).toBeGreaterThan(10);
      expect(Math.max(...seen) - Math.min(...seen)).toBe(0);
    });

    test('opens on the last count, with the small differences folded', async ({ page }) => {
      await inDemoYear(page);
      await openCounts(page);
      await expect(page.getByText('Faltó $420.00')).toBeVisible();
      // A past year's date carries its year ("1 dic 2026"), so the label depends on today.
      await expect(picker(page).locator('option')).toHaveText([
        /^1 dic( \d{4})?$/,
        /^24 nov( \d{4})?$/,
      ]);
      await expect(missing(page).getByRole('listitem')).toHaveText([
        /Bistec de res.*Debía haber 6\.3\skg\. Contaste 4\.3\skg\..*\$420\.00.*2 kg menos/,
      ]);
      const cheese = page.getByText('Queso Oaxaca');
      await expect(cheese).toBeHidden();
      await page.getByText('2 diferencias pequeñas').click();
      await expect(cheese).toBeVisible();
      await expect(page.getByText('Son de 3% o menos. No se suman.')).toBeVisible();

      const axe = await new AxeBuilder({ page }).include('.inventory').analyze();
      expect(axe.violations).toEqual([]);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide).toBeLessThanOrEqual(0);
    });

    test('another date is one choice away, most money first', async ({ page }) => {
      await inDemoYear(page);
      await openCounts(page);
      await picker(page).focus();
      // The second count (24 nov); picked by position since its label may carry the year.
      await picker(page).selectOption({ index: 1 });
      await expect(page.getByText('Faltó $238.00')).toBeVisible();
      await expect(missing(page).getByRole('listitem')).toHaveText([
        /Bistec de res.*\$168\.00.*800 g menos/,
        /Queso Oaxaca.*\$70\.00.*500 g menos/,
      ]);
      await expect(picker(page)).toBeFocused();
      await expect(page.getByText('1 diferencia pequeña')).toBeVisible();
    });

    test('an ingredient opens from its difference', async ({ page }) => {
      await openCounts(page);
      await missing(page).getByRole('button').click();
      const panel = page.getByRole('dialog', { name: 'Bistec de res' });
      await expect(panel).toBeVisible();
      // counting it there makes a newer count, and the page stays on this one
      await panel.getByLabel('Cantidad contada (kg)').fill('3');
      await panel.getByRole('button', { name: 'Guardar', exact: true }).click();
      await expect(panel).toHaveCount(0);
      await expect(picker(page).locator('option')).toHaveCount(3);
      await expect(page.getByText('Faltó $420.00')).toBeVisible();
    });

    test('counts now, sees it here, and undoes it', async ({ page }) => {
      await openCounts(page);
      await count(page, 'Aguacate Hass', '0.5');
      await expect(page.getByText('Faltó $17.80')).toBeVisible();
      await expect(missing(page).getByRole('listitem')).toHaveText([
        /Aguacate Hass.*Debía haber 700\sg\. Contaste 500\sg\..*\$17\.80.*200 g menos/,
      ]);
      await expect(picker(page).locator('option')).toHaveCount(3);
      await click(page, 'Deshacer');
      await expect(page.getByText('Faltó $420.00')).toBeVisible();
      await expect(picker(page).locator('option')).toHaveCount(2);
    });

    test('a surplus is not money missing, and a count that matches says so', async ({ page }) => {
      await openCounts(page);
      await count(page, 'Aguacate Hass', '1');
      await expect(page.getByText('Faltó $0.00')).toBeVisible();
      await expect(missing(page).getByRole('listitem')).toHaveText([/\$26\.70.*300 g más/]);
      await count(page, 'Aguacate Hass', '1');
      await expect(page.getByText('No faltó nada importante')).toBeVisible();
      // two counts of one day say their hour
      await expect(picker(page).locator('option').first()).toHaveText(/, \d\d:\d\d$/);
    });

    test('nobody has counted yet', async ({ page }) => {
      await page.route('**/v1/inventory/counts?*', (route) =>
        route.fulfill({ json: { items: [], next_cursor: null } }),
      );
      await openCounts(page);
      await expect(page.getByRole('heading', { name: 'Todavía no has contado' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Contar', exact: true })).toBeEnabled();
      await expect(picker(page)).toHaveCount(0);
    });

    test('a count that does not load is asked for again', async ({ page }) => {
      let fail = true;
      await page.route('**/variance', (route) => (fail ? route.abort() : route.continue()));
      await openCounts(page);
      await expect(page.getByText(/^No se pudo cargar/)).toBeVisible();
      fail = false;
      await click(page, 'Intentar de nuevo');
      await expect(page.getByText('Faltó $420.00')).toBeVisible();
    });
  });
}

for (const width of [320, 360]) {
  test(`the three tabs fit a phone of ${width} px, and keep the focus`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await openCounts(page);
    const tab = page.getByRole('button', { name: 'Conteos', exact: true });
    await expect(tab).toBeFocused();
    const box = await tab.boundingBox();
    expect((box?.x ?? width) + (box?.width ?? 0)).toBeLessThanOrEqual(width - 8);
    for (const name of ['Insumos', 'Recetas', 'Conteos']) {
      await click(page, name);
      const wide = await page
        .locator('.panel')
        .evaluateAll((all) => Math.max(...all.map((x) => x.scrollWidth - x.clientWidth)));
      expect(wide, name).toBeLessThanOrEqual(0);
    }
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/ancho-${width}.png` });
  });
}
