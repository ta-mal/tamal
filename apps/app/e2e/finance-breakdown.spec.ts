import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Desglose (#1114) against the mock API: the demo week's statement against the previous
 * window (mock: sales $171,200, insumos $56,500, profit $79,000). Read only. Screenshots go where
 * TAMAL_SHOTS_DIR says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

async function goFinance(page: Page): Promise<void> {
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) {
    await direct.click();
    return;
  }
  await navigation(page).getByRole('button', { name: 'Más' }).click();
  await page
    .getByRole('dialog', { name: 'Más secciones' })
    .getByRole('button', { name: /^Finanzas/ })
    .click();
}

async function openBreakdown(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
}

// columns after "Concepto": this period, % de ventas, previous, effect on profit
const cell = (page: Page, row: string, n: number) => page.locator(`[data-row="${row}"] td`).nth(n);
const NOW = 0;
const PCT = 1;
const BEFORE = 2;
const EFFECT = 3;

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`desglose at ${name}`, () => {
    test.use({ viewport: size });

    test('shows the income statement with % of sales and effects on profit', async ({ page }) => {
      await openBreakdown(page);
      const head = await page.locator('.finance-table thead th:visible').allTextContents();
      expect(head).toEqual(
        name === 'phone'
          ? ['Concepto', 'Esta semana', 'Efecto en utilidad']
          : ['Concepto', 'Esta semana', '% de ventas', 'Semana pasada', 'Efecto en utilidad'],
      );
      await expect(page.locator('.finance-table tbody tr[data-row]')).toHaveCount(9);
      await expect(cell(page, 'net_sales', NOW)).toContainText('$184,500');
      await expect(cell(page, 'net_sales', PCT)).toHaveText('100.0%');
      await expect(cell(page, 'net_sales', BEFORE)).toHaveText('$171,200');
      await expect(cell(page, 'net_sales', EFFECT)).toHaveText('+$13,300');
      // a cost that rose takes from the profit: minus, and the loss tone
      await expect(cell(page, 'cost_of_goods', EFFECT)).toHaveText('−$6,300');
      await expect(cell(page, 'cost_of_goods', EFFECT)).toHaveClass(/tone-bad/);
      await expect(cell(page, 'cost_of_goods', PCT)).toHaveText('34.0%');
      if (name === 'phone')
        await expect(page.locator('[data-row="cost_of_goods"] th')).toContainText('34.0% ventas');
      await expect(cell(page, 'waste_value', NOW)).toContainText('$860');
      await expect(cell(page, 'waste_value', EFFECT)).toHaveText('−$140');
      // waste is under the gross profit: 184,500 − 62,800 − 860
      await expect(cell(page, 'gross_profit', NOW)).toContainText('$120,840');
      await expect(cell(page, 'gross_profit', EFFECT)).toHaveText('+$6,860');
      await expect(cell(page, 'fixed', NOW)).toContainText('$8,517');
      await expect(cell(page, 'variable', NOW)).toContainText('$1,200');
      await expect(cell(page, 'net_profit', EFFECT)).toHaveText('+$523');
      await expect(page.getByTestId('result')).toHaveText('$79,523');
      await expect(page.getByTestId('share').locator('li')).toHaveText([
        'Insumos y merma34.5%',
        'Nómina15.4%',
        'Gastos5.3%',
        'Comisiones1.7%',
        'Utilidad43.1%',
      ]);
      await expect(page.getByTestId('break-even')).toHaveText('$58,603');
      await expect(page.getByText('Lo pasaste por $125,897')).toBeVisible();
      await expect(page.getByTestId('prime')).toHaveText('50.0%');
      await expect(page.getByText('Subió 2.7 pts · antes 47.3%')).toBeVisible();
      await expect(page.getByText(/de cada \$100/i)).toHaveCount(0);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      // nor does the table scroll inside its own box with the demo's figures
      const inner = await page
        .locator('.finance-table-wrap')
        .evaluate((e) => e.scrollWidth - e.clientWidth);
      expect(inner).toBeLessThanOrEqual(0);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/1354-desglose-${name}.png`, fullPage: true });
    });

    test('is axe clean', async ({ page }) => {
      await openBreakdown(page);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    });
  });
}

test.describe('desglose rules', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the profit is the same in Desglose, in Resumen and in the API', async ({ page }) => {
    const statement = page.waitForResponse(
      (r) =>
        r.url().includes('income-statement') &&
        r.url().includes('granularity=total') &&
        r.url().includes('start=2026-11-30'),
    );
    await signInDemo(page, 'dueño');
    await goFinance(page);
    const inSummary = await page.getByTestId('profit').innerText();
    await page.getByRole('tab', { name: 'Desglose' }).click();
    const api = ((await (await statement).json()) as { total: { lines: { net_profit: number } } })
      .total.lines.net_profit;
    expect(api).toBe(7952338);
    expect(inSummary).toBe('$79,523');
    await expect(cell(page, 'net_profit', NOW)).toContainText('$79,523');
    await expect(cell(page, 'net_profit', NOW)).not.toHaveClass(/is-loss/);
  });

  test('both periods are asked for, the previous with the same window rule as Resumen', async ({
    page,
  }) => {
    const urls: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('income-statement') && r.url().includes('granularity=total'))
        urls.push(r.url());
    });
    await openBreakdown(page);
    await expect.poll(() => urls.length).toBeGreaterThanOrEqual(2);
    const starts = [...new Set(urls.map((u) => new URL(u).searchParams.get('start')))].sort();
    // Monday 30 Nov to the 1st, and the same days one week before
    expect(starts).toEqual(['2026-11-23', '2026-11-30']);
  });

  test('a period or branch picked in one tab holds in the other', async ({ page }) => {
    await openBreakdown(page);
    await page.getByLabel('Periodo').selectOption({ label: 'Día' });
    await expect(page.locator('.finance-table thead th').nth(1)).toHaveText('Hoy');
    await expect(page.locator('.finance-table thead th').nth(3)).toHaveText('Martes pasado');
    const branch = page.getByLabel('Sucursal');
    const options = await branch.locator('option').count();
    if (options > 1) await branch.selectOption({ index: 1 });
    const chosen = await branch.inputValue();
    await page.getByRole('tab', { name: 'Resumen' }).click();
    const periods = page.getByLabel('Periodo');
    await expect(periods).toHaveValue('day');
    await expect(branch).toHaveValue(chosen);
    await periods.selectOption({ label: 'Mes' });
    await page.getByRole('tab', { name: 'Desglose' }).click();
    await expect(periods).toHaveValue('month');
    await expect(page.locator('.finance-table thead th').nth(1)).toHaveText('Este mes');
    await expect(branch).toHaveValue(chosen);
  });

  test('fixed and variable expenses open into their categories', async ({ page }) => {
    await openBreakdown(page);
    await expect(page.locator('.finance-expander')).toHaveCount(2);
    const fixed = page.getByRole('button', { name: /Gastos fijos/ });
    await expect(fixed).toHaveAttribute('aria-expanded', 'false');
    await fixed.press('Enter');
    await expect(fixed).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.is-detail th')).toHaveText(['Renta', 'Luz, agua y gas']);
    await fixed.press('Enter');
    await expect(page.locator('.is-detail')).toHaveCount(0);
    await page.getByRole('button', { name: /Gastos variables/ }).click();
    await expect(page.locator('.is-detail th')).toHaveText(['Mantenimiento']);
  });

  test('without the categories there is one Gastos row and no break-even', async ({ page }) => {
    await page.route('**/v1/finance/expense-categories*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
      }),
    );
    await openBreakdown(page);
    await expect(page.locator('[data-row="expenses"] th')).toContainText('Gastos');
    await expect(page.locator('[data-row="fixed"]')).toHaveCount(0);
    await expect(page.getByTestId('break-even-none')).toContainText('No se puede calcular');
  });

  test('a loss reads as a loss, in the table and the result card', async ({ page }) => {
    await page.route('**/v1/finance/income-statement*', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as {
        total: { lines: { net_profit: number } };
        periods: { lines: { net_profit: number } }[];
      };
      body.total.lines.net_profit = -250_000;
      // a negative day too, so Resumen shows its own loss colour to compare with
      const day = body.periods[0];
      if (day) day.lines.net_profit = -250_000;
      await route.fulfill({ response: res, json: body });
    });
    await openBreakdownLoose(page);
    await expect(cell(page, 'net_profit', NOW)).toContainText('−$2,500');
    await expect(cell(page, 'net_profit', NOW)).toHaveClass(/is-loss/);
    await expect(page.locator('.finance-table .is-loss')).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Pérdida de operación' })).toContainText(
      '$2,500',
    );
    const tableRed = await cell(page, 'net_profit', NOW).evaluate((e) => getComputedStyle(e).color);
    await page.getByRole('tab', { name: 'Resumen' }).click();
    // the month legend says the worst day in the loss colour
    await page.getByLabel('Periodo').selectOption({ label: 'Mes' });
    await page.getByRole('button', { name: 'Utilidad', exact: true }).click();
    const resumenRed = await page
      .locator('.is-loss-value')
      .first()
      .evaluate((e) => getComputedStyle(e).color);
    expect(tableRed).toBe(resumenRed);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('an error says so and retrying loads it', async ({ page }) => {
    let fail = true;
    await page.route('**/v1/finance/income-statement*', async (route) => {
      if (fail && route.request().url().includes('granularity=total'))
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
        });
      else await route.continue();
    });
    await openBreakdownLoose(page);
    await expect(page.getByRole('alert')).toHaveText('Algo falló');
    fail = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByTestId('breakdown')).toBeVisible();
  });

  test('no sales says so', async ({ page }) => {
    await page.route('**/v1/finance/income-statement*', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as {
        total: { lines: Record<string, number | unknown[]> };
      };
      const l = body.total.lines;
      Object.assign(l, { net_sales: 0, expenses: 0, payroll: 0 });
      await route.fulfill({ response: res, json: body });
    });
    await openBreakdownLoose(page);
    await expect(page.getByText('Aún no hay ventas esta semana')).toBeVisible();
  });

  test('shows a skeleton while loading, and the offline chip', async ({ page, context }) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await page.route('**/v1/finance/income-statement*', async (route) => {
      if (route.request().url().includes('granularity=total')) await gate;
      await route.continue();
    });
    await openBreakdownLoose(page);
    await expect(page.getByRole('status', { name: 'Cargando el desglose…' })).toBeVisible();
    release();
    await expect(page.getByTestId('breakdown')).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByText('Sin internet: se muestra lo último que se cargó')).toBeVisible();
  });
});

/** Opens the Desglose tab without waiting for the table (the figures of Resumen load first). */
async function openBreakdownLoose(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await page.getByRole('tab', { name: 'Desglose' }).click();
}
