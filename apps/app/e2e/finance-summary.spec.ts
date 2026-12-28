import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { pickPeriod, viewPill } from './finance-helpers';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Resumen (#1111, #1355) against the mock API, which answers profit $79,523, sales
 * $184,500, margin 65.5%. Read only.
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
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
}

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`resumen at ${name}`, () => {
    test.use({ viewport: size });

    test('shows the profit and the four figures, with no horizontal scroll', async ({ page }) => {
      await openSummary(page);
      const hero = page.getByRole('region', { name: 'Utilidad de operación' });
      await expect(hero).toContainText('43.1% de tus ventas · +$523 contra la semana pasada');
      const figure_ = (id: string) => page.locator(`[data-figure="${id}"]`);
      await expect(figure_('sales')).toContainText('$184,500');
      await expect(figure_('sales')).toContainText('antes $171,200 · sin IVA');
      await expect(figure_('ticket')).toContainText(/\$\d/);
      await expect(figure_('ticket')).toContainText(/antes \$[\d,]+ · [\d,]+ cuentas/);
      await expect(figure_('margin')).toContainText('65.5%');
      await expect(figure_('prime')).toContainText('50.0%');
      await expect(figure_('prime')).toContainText('lo normal: 55–65%');
      await expect(page.getByTestId('share').locator('li')).toHaveCount(5);
      await expect(page.getByText(/de cada \$100/i)).toHaveCount(0);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      const card = await page.locator('.finance-hero').boundingBox();
      const figures = page.locator('.finance-figure');
      const [first, second, last] = await Promise.all(
        [0, 1, 3].map((i) => figures.nth(i).boundingBox()),
      );
      if (card === null || !first || !second || !last) throw new Error('missing boxes');
      // the figures come under the hero: one row of four on a laptop, two by two on a phone
      expect(first.y).toBeGreaterThan(card.y + card.height - 1);
      // no amount breaks in two
      for (const value of await page.locator('.finance-figure-value').all()) {
        expect((await value.boundingBox())?.height).toBeLessThan(50);
      }
      expect(Math.abs(second.y - first.y)).toBeLessThan(2);
      if (name === 'laptop') expect(Math.abs(last.y - first.y)).toBeLessThan(2);
      else expect(last.y).toBeGreaterThan(first.y);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/1355-resumen-${name}.png`, fullPage: true });
    });

    test('names the star dish and the ones that leave little (#1112)', async ({ page }) => {
      await openSummary(page);
      const star = page.getByRole('region', { name: 'Mayor ganancia' });
      await expect(star.getByText('Tacos al pastor (orden de 3)')).toBeVisible();
      await expect(star.getByText(/^dejó \$[\d,]+$/)).toBeVisible();
      const little = page.getByRole('region', { name: 'Menor ganancia' });
      await expect(little.getByText('Agua mineral')).toBeVisible();
      await expect(little.getByText(/^dejó \$[\d,]+$/)).toBeVisible();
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
  await expect(viewPill(page)).toHaveAccessibleName('Ver Semana');
  await expect(page.getByLabel('Sucursal')).toHaveValue('');
  await pickPeriod(page, 'Mes');
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
  await page.getByRole('tab', { name: 'Resumen' }).click();
  await expect(viewPill(page)).toHaveAccessibleName('Ver Mes');
  await expect(page.getByLabel('Sucursal')).toHaveValue('');
});

test('an error says so and retrying loads it', async ({ page }) => {
  let fail = true;
  // "Tu resumen del lunes" comes from the by-day statement, a read of its own that lands above
  // the retry button, on a loaded runner after the button is drawn (TM-1860): hold it back so
  // every run meets that order.
  await page.route('**/v1/finance/income-statement*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.continue();
  });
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
  // the settled screen: the entry above the alert is drawn, so the retry button stops moving
  await expect(page.locator('.daily-entry')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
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
  // a goal is set before the week has sales (#1357)
  await page.getByRole('button', { name: 'Metas', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Metas de venta' })).toBeVisible();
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

test('a loss has its own words, with the amount lost, on the green card', async ({ page }) => {
  await page.route('**/v1/reports/dashboard*', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { net_profit: { value: number } };
    body.net_profit.value = -250_000;
    await route.fulfill({ response: res, json: body });
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByRole('region', { name: 'Pérdida de operación' })).toContainText(
    'Pérdida de operación',
  );
  await expect(page.getByTestId('profit')).toHaveText('$2,500');
  await expect(page.locator('.finance-hero')).toHaveClass(/is-loss/);
  // the card stays green; only the figure changes colour, readable on its lightest corner (#1398)
  const [figure, words] = await page.locator('.finance-hero').evaluate((el) =>
    ['.finance-hero-value', '.finance-hero-label'].map((q) => {
      const part = el.querySelector(q);
      return part === null ? '' : getComputedStyle(part).color;
    }),
  );
  expect(figure).toBe('rgb(255, 179, 167)');
  expect(words).not.toBe(figure);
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

test.describe('Para revisar, the daily chart, the split of sales (#1113, #1355)', () => {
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

  test('the chart opens on sales, switches to profit by keyboard, and has 7 places', async ({
    page,
  }) => {
    await openSummary(page);
    const view = page.getByRole('group', { name: 'Qué muestra la gráfica' });
    const sales = view.getByRole('button', { name: 'Ventas' });
    const profit = view.getByRole('button', { name: 'Utilidad' });
    await expect(sales).toHaveAttribute('aria-pressed', 'true');
    await expect(profit).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('Ventas netas por día')).toBeVisible();
    // the demo day is a Tuesday: two days have a figure, five places wait
    const bars = page.locator('.finance-bar');
    await expect(bars).toHaveCount(7);
    await expect(page.locator('.finance-bar-fill')).toHaveCount(2);
    await expect(page.locator('.finance-bar.is-today')).toHaveCount(1);
    const sum = async () =>
      (
        await bars.evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-value'))))
      ).reduce((a, b) => a + b, 0);
    expect(await sum()).toBe(18450000);
    await profit.focus();
    await page.keyboard.press('Enter');
    await expect(profit).toHaveAttribute('aria-pressed', 'true');
    await expect(sales).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('Utilidad por día')).toBeVisible();
    expect(await sum()).toBe(7952338);
  });

  test('no tickets shows no average', async ({ page }) => {
    await page.route('**/v1/reports/dashboard*', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { tickets: { value: number } };
      body.tickets.value = 0;
      await route.fulfill({ response: res, json: body });
    });
    await openSummary(page);
    const ticket = page.locator('[data-figure="ticket"]');
    await expect(ticket).toContainText('—');
    await expect(ticket).toContainText('Sin cuentas');
    await expect(ticket).not.toContainText('antes');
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
    await expect(page.getByTestId('profit')).toHaveText('$79,523');
    await expect(page.getByText('No pudimos cargar el detalle')).toBeVisible();
    await expect(page.getByTestId('chart-bars')).toHaveCount(0);
    await expect(page.getByTestId('share')).toHaveCount(0);
  });

  test('the bars are not tab stops; a screen reader gets one line per day', async ({ page }) => {
    await openSummary(page);
    await expect(page.locator('.finance-bar[tabindex]')).toHaveCount(0);
    const lines = await page.getByTestId('chart-days').locator('li').allTextContents();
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
          await pickPeriod(page, period);
          await page.getByRole('button', { name: 'Utilidad', exact: true }).click();
          await expect(page.locator('.finance-bar.is-neg')).toHaveCount(1);
          const chart = await page.getByTestId('chart-bars').boundingBox();
          if (chart === null) throw new Error('missing chart');
          if (period === 'Mes' || size === 'phone') {
            // no value over a month's thin bars or a phone's narrow ones: the legend says them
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
    await pickPeriod(page, 'Día');
    await expect(page.getByTestId('profit')).toBeVisible();
    await expect(page.getByTestId('chart-bars')).toHaveCount(0);
  });

  test('the month has one bar per day', async ({ page }) => {
    await openSummary(page);
    await pickPeriod(page, 'Mes');
    // the clock is frozen on the mock's demo day (2026-12-01): the month so far is one day
    await expect(page.locator('.finance-bar')).toHaveCount(1);
  });

  test('a loss in the split says what was lost, in the loss tone', async ({ page }) => {
    await page.route('**/v1/finance/income-statement*', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as {
        total: { lines: { net_sales: number; cost_of_goods: number } };
      };
      body.total.lines.cost_of_goods = Math.round(body.total.lines.net_sales * 1.1);
      await route.fulfill({ response: res, json: body });
    });
    await openSummary(page);
    const split = page.getByRole('region', { name: 'Cómo se reparten tus ventas' });
    await expect(split.locator('[data-part="loss"]')).toContainText('Pérdida');
    await expect(split.locator('[data-part="profit"]')).toHaveCount(0);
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
