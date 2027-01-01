import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { cost, NORTE, openTab, pay, serveLedger, TODAY, typeAmount } from './ledger-api';
import { animationsEnded } from './shell-helpers';

/**
 * Finanzas › El mes (#1118, #2061): what was paid in a month, in one list, with the lists answered
 * as the real API does (`ledger-api.ts`). Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

const total = (page: Page) => page.locator('.category-bar strong');
const rows = (page: Page) =>
  page.getByRole('list', { name: 'Lo que se pagó en el mes' }).getByRole('listitem');
const previous = (page: Page) => page.getByRole('button', { name: 'Mes anterior' });
const next = (page: Page) => page.getByRole('button', { name: 'Mes siguiente' });
const centavos = (text: string) => Number(text.replace(/[^\d]/g, ''));

/** What the rows add up to, read from the screen. */
const added = async (page: Page) =>
  (await rows(page).locator('.expense-money').allInnerTexts())
    .map(centavos)
    .reduce((sum, each) => sum + each, 0);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(TODAY);
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`el mes at ${name}`, () => {
    test.use({ viewport: size });

    test('C1, C2: one list that adds up to the bar; the fixed costs are the API’s', async ({
      page,
    }) => {
      await serveLedger(page);
      await openTab(page, 'El mes');
      await expect(page.locator('.category-bar h3')).toHaveText('Total de diciembre');
      await expect(total(page)).toHaveText('$75,943.25');
      expect(await added(page)).toBe(7_594_325);
      await expect(page.locator('.ledger-total')).toContainText('$75,943.25');
      const parts = page.getByRole('list', { name: 'Nómina, costos fijos y gastos' });
      await expect(parts).toContainText('Nómina$52,200.00');
      await expect(parts).toContainText('Costos fijos$22,999.80');
      await expect(parts).toContainText('Gastos$743.45');

      // 20 days of 31, as the statement charges them, without the expense of the same category
      const rent = rows(page).filter({ hasText: 'Renta del local' });
      await expect(rent).toContainText('20 de 31 días, $29,000.00 al mes');
      await expect(rent.locator('.expense-money')).toHaveText('$18,709.60');
      await expect(
        rows(page)
          .filter({ hasText: /^LuzCostos fijos/ })
          .locator('.expense-money'),
      ).toHaveText('$4,290.20');
      await expect(rows(page).filter({ hasText: 'Limpieza' })).toContainText('2 gastos$620.00');
      await animationsEnded(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/mes-${name}.png` });
    });

    test('the week with nothing recorded is first, and saving it changes the total', async ({
      page,
    }) => {
      await serveLedger(page);
      await openTab(page, 'El mes');
      const first = rows(page).first();
      await expect(first).toContainText('14 dic – 20 dic 2026');
      await first.getByRole('button', { name: /^Capturar/ }).click();
      const panel = page.getByRole('dialog', { name: 'Nueva nómina' });
      await expect(panel.getByLabel('Del', { exact: true })).toHaveValue('2026-12-14');
      await typeAmount(page, '100000');
      await panel.getByRole('button', { name: 'Guardar' }).click();
      await expect(panel).toBeHidden();
      await expect(total(page)).toHaveText('$76,943.25');
      await expect(page.getByText('Sin capturar')).toHaveCount(0);
      expect(await added(page)).toBe(7_694_325);
    });
  });
}

test('C5, C6: the arrows change the figures, not past this month; an ended cost stays behind', async ({
  page,
}) => {
  await serveLedger(page);
  await openTab(page, 'El mes');
  await expect(total(page)).toHaveText('$75,943.25');
  await expect(next(page)).toBeDisabled();
  await expect(rows(page).filter({ hasText: 'Fumigación' })).toHaveCount(0);

  await previous(page).click();
  await expect(page.getByRole('heading', { name: 'Noviembre 2026' })).toBeVisible();
  await expect(total(page)).toHaveText('$63,149.00');
  expect(await added(page)).toBe(6_314_900);
  const ended = rows(page).filter({ hasText: 'Fumigación' });
  await expect(ended).toContainText('15 de 30 días');
  await expect(ended.locator('.expense-money')).toHaveText('$1,500.00');

  await next(page).click();
  await expect(total(page)).toHaveText('$75,943.25');
  await expect(next(page)).toBeDisabled();
});

test('the colours are the ones the restaurant chose', async ({ page }) => {
  await serveLedger(page);
  await page.route('**/v1/settings', async (route) => {
    const response = await route.fetch();
    const settings = (await response.json()) as { chart_colors: Record<string, string> };
    settings.chart_colors.payroll = 'rosa';
    return route.fulfill({ json: settings });
  });
  await openTab(page, 'El mes');
  await expect(rows(page).first().locator('.category-chip')).toHaveCSS(
    'background-color',
    'rgb(243, 182, 208)',
  );
  await expect(page.locator('.category-bar li i').first()).toHaveCSS(
    'background-color',
    'rgb(243, 182, 208)',
  );
});

test('a branch has its own month', async ({ page }) => {
  await serveLedger(page, {
    branches: 2,
    payroll: [
      pay(1, '2026-11-30', '2026-12-20', 100_000),
      pay(2, '2026-11-30', '2026-12-13', 70_000, { location_id: NORTE }),
    ],
  });
  await openTab(page, 'El mes');
  await expect(rows(page).first()).toContainText('Norte');
  await expect(rows(page).first()).toContainText('Sin capturar');
  await page.getByLabel('Sucursal').selectOption('Norte');
  await expect(total(page)).toHaveText('$700.00');
  await page.getByLabel('Sucursal').selectOption('Centro');
  await expect(page.getByText('Sin capturar')).toHaveCount(0);
  await expect(total(page)).toHaveText('$24,743.25');
});

test('two costs of one category are one row, with the figure the API gives', async ({ page }) => {
  await serveLedger(page, {
    costs: [cost(1, 'Renta del local', 1, 2_000_000), cost(2, 'Bodega', 1, 900_000)],
  });
  await openTab(page, 'El mes');
  const row = rows(page).filter({ hasText: 'Renta del local, Bodega' });
  await expect(row).toContainText('$29,000.00 al mes');
  await expect(row.locator('.expense-money')).toHaveText('$18,709.60');
});

test('a month that does not load says so, with no figures of the other', async ({ page }) => {
  const api = await serveLedger(page);
  await openTab(page, 'El mes');
  await expect(total(page)).toBeVisible();
  api.deaf = true;
  await previous(page).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(total(page)).toHaveCount(0);
  api.deaf = false;
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(total(page)).toHaveText('$63,149.00');
});

test('the six tabs are one line each at 390', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveLedger(page);
  await openTab(page, 'El mes');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(6);
  const heights = await tabs.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  expect(heights[0]).toBeGreaterThanOrEqual(48);
  expect(heights[0]).toBeLessThanOrEqual(56);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
});
