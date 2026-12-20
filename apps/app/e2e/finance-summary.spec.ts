import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Resumen (#1111) against the mock API, which answers profit
 * $80,383 (+1.8%; $80,383.38 in the Desglose), sales $184,500, insumos $62,800, margin 66.0%. Read only.
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

// The mock's demo day is 2026-12-01: freeze the browser clock there so Semana/Mes never drift.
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

async function openSummary(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByTestId('profit')).toHaveText('$80,383');
}

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`resumen at ${name}`, () => {
    test.use({ viewport: size });

    test('shows the profit and the three figures, with no horizontal scroll', async ({ page }) => {
      await openSummary(page);
      await expect(page.getByRole('region', { name: 'Ganaste' })).toContainText(
        'Ganaste esta semana',
      );
      await expect(page.getByText('+$1,383 vs la semana pasada · +1.8%')).toBeVisible();
      await expect(page.getByText('$184,500')).toBeVisible();
      await expect(page.getByText('$62,800')).toBeVisible();
      await expect(page.getByText('66.0%')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      const hero = await page.locator('.finance-hero').boundingBox();
      const figure = await page.locator('.finance-figure').first().boundingBox();
      if (hero === null || figure === null) throw new Error('missing boxes');
      // the figures come under the hero; from a laptop up the three sit in one row (option B)
      expect(figure.y).toBeGreaterThan(hero.y + hero.height - 1);
      const third = await page.locator('.finance-figure').nth(2).boundingBox();
      if (third === null) throw new Error('missing boxes');
      if (name === 'laptop') expect(Math.abs(third.y - figure.y)).toBeLessThan(2);
      else expect(third.y).toBeGreaterThan(figure.y);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/resumen-${name}.png`, fullPage: true });
    });

    test('names the star dish and the ones that leave little (#1112)', async ({ page }) => {
      await openSummary(page);
      const star = page.getByRole('region', { name: 'Tu estrella' });
      await expect(star.getByText('Tacos al pastor (orden de 3)')).toBeVisible();
      await expect(star.getByText(/^dejó \$[\d,]+$/)).toBeVisible();
      const little = page.getByRole('region', { name: 'Deja poco' });
      await expect(little.getByText('Agua mineral')).toBeVisible();
      await expect(little.getByText('margen de 54%')).toBeVisible();
      const a = await star.boundingBox();
      const b = await little.boundingBox();
      if (a === null || b === null) throw new Error('missing boxes');
      // two small cards side by side (option B), on a phone too
      expect(b.x).toBeGreaterThan(a.x + a.width - 1);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      if (SHOTS !== undefined)
        await page.locator('.finance-dishes').screenshot({ path: `${SHOTS}/dishes-${name}.png` });
    });

    test('is axe clean', async ({ page }) => {
      await openSummary(page);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    });
  });
}

test('the tabs share the period and the branch', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSummary(page);
  await expect(page.getByLabel('Periodo')).toHaveValue('week');
  await expect(page.getByLabel('Sucursal')).toHaveValue('');
  await page.getByLabel('Periodo').selectOption({ label: 'Mes' });
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
  await page.getByRole('tab', { name: 'Resumen' }).click();
  await expect(page.getByLabel('Periodo')).toHaveValue('month');
  await expect(page.getByLabel('Sucursal')).toHaveValue('');
});

test('an error says so and retrying loads it', async ({ page }) => {
  let fail = true;
  await page.route('**/v1/reports/dashboard*', async (route) => {
    if (fail)
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
      });
    else await route.continue();
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByRole('alert')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByTestId('profit')).toHaveText('$80,383');
});

test('no sales says so', async ({ page }) => {
  await page.route('**/v1/reports/dashboard*', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as {
      net_sales: { value: number };
      tickets: { value: number };
    };
    body.net_sales.value = 0;
    body.tickets.value = 0;
    await route.fulfill({ response: res, json: body });
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByText('Aún no hay ventas esta semana')).toBeVisible();
});

test('shows a skeleton while loading and a chip when offline', async ({ page, context }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route('**/v1/reports/dashboard*', async (route) => {
    await gate;
    await route.continue();
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByRole('status', { name: 'Cargando el resumen…' })).toBeVisible();
  release();
  await expect(page.getByTestId('profit')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Sin internet: se muestra lo último que se cargó')).toBeVisible();
});

test('a loss says Perdiste with the amount lost, in the loss card', async ({ page }) => {
  await page.route('**/v1/reports/dashboard*', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { net_profit: { value: number } };
    body.net_profit.value = -250_000;
    await route.fulfill({ response: res, json: body });
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByRole('region', { name: 'Perdiste' })).toContainText(
    'Perdiste esta semana',
  );
  await expect(page.getByTestId('profit')).toHaveText('$2,500');
  await expect(page.locator('.finance-hero')).toHaveClass(/is-loss/);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('"+ Nuevo gasto" opens Gastos y nómina with the form open, once', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSummary(page);
  await page.getByRole('button', { name: '+ Nuevo gasto' }).click();
  await expect(page.getByRole('dialog', { name: 'Nuevo gasto' })).toBeVisible();
  // the one-shot mark is gone: a reload does not open the form again
  expect(new URL(page.url()).searchParams.has('gasto')).toBe(false);
});

test('Resumen is not repeated as a card title', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSummary(page);
  await expect(page.getByRole('heading', { name: 'Resumen' })).toHaveCount(0);
});

test.describe('Para revisar, ganancia por día, De cada $100 (#1113)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the demo week shows what to review beside the hero, linking where it is recorded', async ({
    page,
  }) => {
    await openSummary(page);
    const missing = page.getByRole('region', { name: 'Para revisar' });
    await expect(missing).toBeVisible();
    await expect(missing).toContainText('3 pendientes');
    await expect(
      missing.getByText('Falta la nómina del 30 de noviembre al 6 de diciembre'),
    ).toBeVisible();
    // beside the hero on a laptop (option B)
    const m = await missing.boundingBox();
    const hero = await page.locator('.finance-hero').boundingBox();
    if (m === null || hero === null) throw new Error('missing boxes');
    expect(m.x).toBeGreaterThanOrEqual(hero.x + hero.width);
    // only the missing payroll is recorded in Gastos y nómina: one "Capturar" of three
    await expect(missing.getByRole('button')).toHaveCount(1);
    await missing.getByRole('button', { name: /nómina/ }).click();
    await expect(page.getByRole('heading', { name: 'Gastos y nómina' })).toBeVisible();
  });

  test('the bars add up to Ganaste and De cada $100 adds up to 100', async ({ page }) => {
    const statement = page.waitForResponse((r) => r.url().includes('income-statement'));
    await openSummary(page);
    const days = ((await (await statement).json()) as { periods: unknown[] }).periods.length;
    const bars = page.locator('.finance-bar');
    await expect(bars).toHaveCount(days);
    const profits = await bars.evaluateAll((els) =>
      els.map((e) => Number(e.getAttribute('data-profit'))),
    );
    expect(profits.reduce((a, b) => a + b, 0)).toBe(8038338);
    await expect(page.locator('.finance-bar.is-today')).toHaveCount(1);
    const parts = await page
      .getByTestId('split')
      .locator('li')
      .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-pesos'))));
    expect(parts).toHaveLength(5);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
    await expect(page.getByRole('region', { name: 'De cada $100 que vendiste' })).toBeVisible();
    if (SHOTS !== undefined) {
      for (const [name, width] of [
        ['phone', 390],
        ['laptop', 1280],
      ] as const) {
        await page.setViewportSize({ width, height: 2400 });
        await page.locator('.finance').screenshot({ path: `${SHOTS}/resumen-1113-${name}.png` });
      }
    }
  });

  test('the statement failing keeps the figures and offers a retry for the detail', async ({
    page,
  }) => {
    await page.route('**/v1/finance/income-statement*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
      }),
    );
    await signInDemo(page, 'dueño');
    await goFinance(page);
    await expect(page.getByTestId('profit')).toHaveText('$80,383');
    await expect(page.getByText('No pudimos cargar el detalle')).toBeVisible();
    await expect(page.getByTestId('profit-bars')).toHaveCount(0);
    await expect(page.getByTestId('split')).toHaveCount(0);
  });

  test('the bars are not tab stops; a screen reader gets one line per day', async ({ page }) => {
    await openSummary(page);
    await expect(page.locator('.finance-bar[tabindex]')).toHaveCount(0);
    const lines = await page.getByTestId('profit-days').locator('li').allTextContents();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines[0]).toMatch(/^lunes \d+: \$/);
  });

  for (const [size, width] of [
    ['phone', 390],
    ['laptop', 1280],
  ] as const) {
    for (const period of ['Semana', 'Mes'] as const) {
      for (const where of ['first', 'middle', 'last'] as const) {
        test(`a negative day (${where} bar) is legible (${period}, ${size})`, async ({ page }) => {
          await page.setViewportSize({ width, height: 900 });
          await page.route('**/v1/finance/income-statement*', async (route) => {
            const res = await route.fetch();
            const body = (await res.json()) as {
              periods: { lines: { net_profit: number } }[];
            };
            const last = body.periods.length - 1;
            const at = where === 'first' ? 0 : where === 'last' ? last : Math.floor(last / 2);
            const day = body.periods[at];
            if (day) day.lines.net_profit = -1_500_000;
            await route.fulfill({ response: res, json: body });
          });
          await openSummary(page);
          await page.getByLabel('Periodo').selectOption({ label: period });
          await expect(page.locator('.finance-bar.is-neg')).toHaveCount(1);
          const chart = await page.getByTestId('profit-bars').boundingBox();
          if (chart === null) throw new Error('missing chart');
          if (period === 'Mes') {
            // no value over the thin bars: one legend line under the chart says them
            await expect(page.locator('.finance-bar-value').first()).toBeHidden();
            const legend = page.getByTestId('chart-legend');
            await expect(legend).toContainText('Peor:');
            await expect(legend).toContainText('−$15,000');
            const l = await legend.boundingBox();
            if (l === null) throw new Error('missing legend');
            expect(l.x).toBeGreaterThanOrEqual(chart.x - 1);
            expect(l.x + l.width).toBeLessThanOrEqual(chart.x + chart.width + 1);
            return;
          }
          const value = page.locator('.finance-bar.is-neg .finance-bar-value');
          await expect(value).toHaveText('−$15,000');
          const v = await value.boundingBox();
          if (v === null) throw new Error('missing value');
          expect(v.x).toBeGreaterThanOrEqual(chart.x - 1);
          expect(v.x + v.width).toBeLessThanOrEqual(chart.x + chart.width + 1);
          for (const label of await page.locator('.finance-bar-day').all()) {
            const l = await label.boundingBox();
            if (l === null || (await label.textContent()) === '') continue;
            const apart =
              v.x + v.width <= l.x ||
              l.x + l.width <= v.x ||
              v.y + v.height <= l.y ||
              l.y + l.height <= v.y;
            expect(apart).toBe(true);
          }
        });
      }
    }
  }

  test('the day period has no chart', async ({ page }) => {
    await openSummary(page);
    await page.getByLabel('Periodo').selectOption({ label: 'Día' });
    await expect(page.getByTestId('profit')).toBeVisible();
    await expect(page.getByTestId('profit-bars')).toHaveCount(0);
  });

  test('the month has one bar per day', async ({ page }) => {
    await openSummary(page);
    await page.getByLabel('Periodo').selectOption({ label: 'Mes' });
    // the clock is frozen on the mock's demo day (2026-12-01): the month so far is one day
    await expect(page.locator('.finance-bar')).toHaveCount(1);
  });

  test('a loss says Perdiste $X de cada $100 in the loss tone', async ({ page }) => {
    await page.route('**/v1/finance/income-statement*', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as {
        total: { lines: { net_sales: number; cost_of_goods: number } };
      };
      body.total.lines.cost_of_goods = Math.round(body.total.lines.net_sales * 1.1);
      await route.fulfill({ response: res, json: body });
    });
    await signInDemo(page, 'dueño');
    await goFinance(page);
    await expect(
      page.getByRole('region', { name: /Perdiste \$\d+ de cada \$100 que vendiste/ }),
    ).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test.describe('reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });
    test('bars appear without animation', async ({ page }) => {
      await openSummary(page);
      const names = await page
        .locator('.finance-bar-fill')
        .first()
        .evaluate((el) => getComputedStyle(el).animationName);
      expect(names).toBe('none');
    });
  });

  test('bars rise (animated) when motion is allowed', async ({ page }) => {
    await openSummary(page);
    const name = await page
      .locator('.finance-bar-fill')
      .first()
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(name).toBe('finance-rise');
  });
});
