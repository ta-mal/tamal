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
  await expect(page.getByTestId('profit')).toHaveText('$80,383');
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
}

const cell = (page: Page, row: string, n: number) => page.locator(`[data-row="${row}"] td`).nth(n);

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`desglose at ${name}`, () => {
    test.use({ viewport: size });

    test('shows the statement, current against previous, with no page scroll', async ({ page }) => {
      await openBreakdown(page);
      const head = await page.locator('.finance-table thead th').allTextContents();
      expect(head).toEqual([
        'Renglón',
        'Esta semana',
        'Semana pasada',
        'Diferencia',
        'De cada $100',
      ]);
      await expect(cell(page, 'net_sales', 0)).toHaveText('$184,500');
      await expect(cell(page, 'net_sales', 1)).toHaveText('$171,200');
      await expect(cell(page, 'net_sales', 2)).toContainText('+$13,300');
      // whole pesos of every $100 on screen; the exact share is read out to a screen reader
      await expect(cell(page, 'net_sales', 3)).toContainText('$100');
      await expect(cell(page, 'net_sales', 3).locator('.sr-only')).toHaveText(' (100.0%)');
      // a cost that rose is amber; the word "Revisa" is only for screen readers, not on screen
      await expect(cell(page, 'cost_of_goods', 2)).toContainText('+$6,300');
      await expect(cell(page, 'cost_of_goods', 2).locator('.sr-only')).toHaveText(' · Revisa');
      await expect(cell(page, 'cost_of_goods', 2).locator('.finance-review')).toHaveCount(0);
      await expect(cell(page, 'cost_of_goods', 2).locator('.finance-change')).toHaveAttribute(
        'data-tone',
        'watch',
      );
      await expect(cell(page, 'net_sales', 2).locator('.finance-change')).toHaveAttribute(
        'data-tone',
        'good',
      );
      if (name === 'phone') {
        const card = await page.locator('.finance').boundingBox();
        const select = await page.getByLabel('Sucursal').boundingBox();
        if (card === null || select === null) throw new Error('missing boxes');
        expect(select.x + select.width).toBeLessThanOrEqual(card.x + card.width);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/desglose-${name}.png`, fullPage: true });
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

  test('Ganancia equals Ganaste in Resumen and the API', async ({ page }) => {
    const statement = page.waitForResponse(
      (r) =>
        r.url().includes('income-statement') &&
        r.url().includes('granularity=total') &&
        r.url().includes('start=2026-11-30'),
    );
    await signInDemo(page, 'dueño');
    await goFinance(page);
    const ganaste = await page.getByTestId('profit').innerText();
    await page.getByRole('tab', { name: 'Desglose' }).click();
    const api = ((await (await statement).json()) as { total: { lines: { net_profit: number } } })
      .total.lines.net_profit;
    expect(api).toBe(8038338);
    // Resumen says whole pesos (option B), the Desglose keeps the centavos: the same number
    expect(ganaste).toBe('$80,383');
    await expect(cell(page, 'net_profit', 0)).toHaveText('$80,383.38');
    await expect(cell(page, 'net_profit', 0)).not.toHaveClass(/is-loss/);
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
    await expect(page.locator('.finance-table thead th').nth(2)).toHaveText('Martes pasado');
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

  test('only Gastos expands, into its categories', async ({ page }) => {
    await openBreakdown(page);
    await expect(page.locator('.finance-expander')).toHaveCount(1);
    const gastos = page.locator('.finance-expander');
    await expect(gastos).toHaveAttribute('aria-expanded', 'false');
    await gastos.click();
    await expect(gastos).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.is-detail').first()).toContainText('Renta');
    await gastos.click();
    await expect(page.locator('.is-detail')).toHaveCount(0);
  });

  test('a loss is red only in the Ganancia value, and says so with the minus', async ({ page }) => {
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
    await expect(cell(page, 'net_profit', 0)).toHaveText('−$2,500');
    await expect(cell(page, 'net_profit', 0)).toHaveClass(/is-loss/);
    await expect(page.locator('.finance-table .is-loss')).toHaveCount(1);
    const tableRed = await cell(page, 'net_profit', 0).evaluate((e) => getComputedStyle(e).color);
    await page.getByRole('tab', { name: 'Resumen' }).click();
    // the month legend says the worst day in the loss colour
    await page.getByLabel('Periodo').selectOption({ label: 'Mes' });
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

test.describe('desglose: qué cambió (#1234)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('explains the change line by line, with the prime cost and the expenses that moved', async ({
    page,
  }) => {
    await openBreakdown(page);
    // mock week: profit $80,383.38 against $79,000
    await expect(page.getByTestId('why-profit')).toHaveText('$80,383');
    await expect(page.getByRole('heading', { name: '¿Por qué ganaste $1,383 más?' })).toBeVisible();
    const why = page.getByTestId('why');
    await expect(why.locator('[data-line="net_sales"]')).toContainText('Vendiste más');
    await expect(why.locator('[data-line="net_sales"]')).toContainText('+$13,300');
    await expect(why.locator('[data-line="cost_of_goods"]')).toContainText(
      'Gastaste más en insumos',
    );
    // a cost that rose takes from the profit: its bar grows left and its amount is the cost colour
    await expect(why.locator('[data-line="cost_of_goods"] .finance-why-bar')).toHaveClass(
      /is-minus/,
    );
    await expect(why.locator('[data-line="cost_of_goods"] .finance-why-amount')).toHaveClass(
      /tone-watch/,
    );
    await expect(why.locator('[data-line="net_profit"]')).toContainText('+$1,383');
    await expect(page.getByRole('heading', { name: 'Costo primo' })).toBeVisible();
    await expect(page.getByTestId('prime')).toHaveText(/^\d+\.\d%$/);
    await expect(page.getByRole('heading', { name: 'Lo que más cambió en gastos' })).toBeVisible();
  });
});
