import { AxeBuilder } from '@axe-core/playwright';
import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  changeStatement,
  goFinance,
  openSummary,
  pageOverflow,
  pickPeriod,
  type Statement,
} from './finance-helpers';
import { animationsEnded, signInDemo } from './shell-helpers';

/**
 * Finanzas › Resumen as a board (#2058) against the mock API, whose demo week sold $184,500 and
 * left $79,523: $83,864 on Monday 30 November and $100,636 on Tuesday 1 December. Read only.
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
const FORTNIGHT = '/gerente?periodo=fechas&desde=2026-11-18&hasta=2026-12-01';
const SERVER_ERROR = {
  status: 500,
  contentType: 'application/json',
  body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
};

// The mock's demo day is 2026-12-01: freeze the browser clock there so Semana/Mes never drift.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

const figure = (page: Page, id: string) => page.locator(`[data-figure="${id}"] strong`);
const chart = (page: Page) => page.getByRole('region', { name: /^Ventas y utilidad por/ });
const points = (page: Page) => chart(page).getByRole('button');
/** The names under the chart that are on screen. */
const names = (page: Page) => chart(page).locator('.board-days button > span:visible');
const ring = (page: Page) => page.getByRole('region', { name: 'Costos y gastos' });
const cost = (page: Page, key: string) => ring(page).locator(`button[data-part="${key}"]`);
const rows = (panel: Locator) => panel.locator('.board-rows > div');
const violations = async (page: Page) => {
  await animationsEnded(page);
  return (await new AxeBuilder({ page }).analyze()).violations;
};
/** The figure on screen, in pesos: "−$2,500" is -2500. */
const pesos = (text: string) => Number(text.replace('−', '-').replace(/[$,]/g, ''));
const whole = (centavos: number) => Math.round(centavos / 100);

/** What leaves its card, or is cut in it, by name. */
const outside = (page: Page) =>
  page.locator('.board-block, .board-chart, .board-costs').evaluateAll((cards) =>
    cards.flatMap((card) => {
      const box = card.getBoundingClientRect();
      return [...card.querySelectorAll('*')]
        .filter((e) => {
          const b = e.getBoundingClientRect();
          if (b.width === 0 || e.closest('.sr-only') !== null) return false;
          return (
            b.left < box.left - 0.5 || b.right > box.right + 0.5 || b.bottom > box.bottom + 0.5
          );
        })
        .map((e) => `${e.tagName}.${e.getAttribute('class') ?? ''}: ${e.textContent}`);
    }),
  );

/** A week that lost, and a Monday that lost more. */
const lossWeek = ({ total, periods }: Statement) => {
  const lose = (l: Statement['total']['lines'], profit: number) => {
    l.cost_of_goods += l.net_profit - profit;
    l.net_profit = profit;
  };
  lose(total.lines, -250_000);
  total.lines.net_margin_pct = '-1.3550';
  if (periods[0]) lose(periods[0].lines, -1_500_000);
};

for (const [name, size] of [
  ['small-phone', { width: 320, height: 640 }],
  ['android', { width: 360, height: 740 }],
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`the board at ${name}`, () => {
    test.use({ viewport: size });

    test('the four figures and the costs are the income statement’s own', async ({ page }) => {
      const answer = page.waitForResponse(
        (r) => r.url().includes('income-statement') && r.url().includes('start=2026-11-30'),
      );
      await openSummary(page);
      const { lines } = ((await (await answer).json()) as Statement).total;
      await expect(page.getByTestId('profit')).toHaveText('$79,523');
      expect(whole(lines.net_profit)).toBe(79_523);
      expect(pesos(await figure(page, 'sales').innerText())).toBe(whole(lines.net_sales));
      expect(pesos(await figure(page, 'costs').innerText())).toBe(
        whole(lines.net_sales - lines.net_profit),
      );
      expect(await figure(page, 'margin').innerText()).toBe(
        `${Number(lines.net_margin_pct).toFixed(1)}%`,
      );
      // the parts are the middle of the ring, and their percents are 100
      const centre = pesos(await page.getByTestId('costs-total').innerText());
      expect(Math.round(centre * 100)).toBe(lines.net_sales - lines.net_profit);
      const parts = (await ring(page).locator('li strong').allInnerTexts()).map(pesos);
      expect(parts.reduce((sum, p) => sum + p, 0)).toBeCloseTo(centre, 2);
      await expect(ring(page).locator('li')).toHaveText([
        'Insumos61%$63,660',
        'Nómina27%$28,500',
        'Gastos9%$9,716.62',
        'Comisiones3%$3,100',
      ]);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
      expect(await outside(page)).toEqual([]);
      expect(await violations(page)).toEqual([]);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/2058-resumen-${name}.png` });
    });

    test('the names under the chart fit, whole and apart', async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-12-30T12:00:00-06:00'));
      for (const [from, to, last] of [
        ['2026-12-28', '2026-12-30', 'Hoy'], // three days
        ['2026-12-17', '2026-12-30', 'Hoy'], // fourteen days
        ['2026-12-01', '2026-12-30', '28–30 dic'], // five weeks, the last of three days
        ['2026-09-28', '2026-12-30', '28–30 dic'], // fourteen weeks
        ['2026-09-27', '2026-12-30', '1–30 dic'], // they touch fifteen: by month
        ['2025-12-30', '2026-12-30', '1–30 dic 2026'], // thirteen months, two Decembers
      ] as const) {
        await page.goto(`/gerente?periodo=fechas&desde=${from}&hasta=${to}`);
        await openThere(page);
        await animationsEnded(page);
        await expect(names(page).last()).toHaveText(last);
        expect(await points(page).count()).toBeLessThanOrEqual(14);
        const boxes = await names(page).evaluateAll((all) =>
          all.map((e) => {
            const [b, card] = [
              e.getBoundingClientRect(),
              e.closest('.board-chart')?.getBoundingClientRect(),
            ];
            return {
              left: b.left,
              right: b.right,
              inside: card !== undefined && b.left > card.left + 8 && b.right < card.right - 8,
            };
          }),
        );
        expect(boxes.every((b) => b.inside)).toBe(true);
        for (const [i, b] of boxes.entries()) {
          if (i > 0) expect(b.left - (boxes[i - 1]?.right ?? 0), `${from} ${i}`).toBeGreaterThan(2);
        }
        expect(await outside(page)).toEqual([]);
        if (SHOTS !== undefined)
          await chart(page).screenshot({ path: `${SHOTS}/2058-nombres-${name}-${from}.png` });
      }
    });

    test('millions, fourteen days and a loss stay in their cards', async ({ page }) => {
      await changeStatement(page, (body) => {
        lossWeek(body);
        for (const { lines } of [body.total, ...body.periods])
          for (const key of Object.keys(lines))
            if (typeof lines[key] === 'number') lines[key] = lines[key] * 100 + 1;
      });
      await page.goto(FORTNIGHT);
      await openThere(page);
      await expect(page.getByTestId('profit')).toHaveText('−$250,000');
      await expect(figure(page, 'sales')).toHaveText('$18,450,000');
      await expect(points(page)).toHaveCount(14);
      await animationsEnded(page);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
      expect(await outside(page)).toEqual([]);
      if (SHOTS !== undefined) {
        await chart(page).screenshot({ path: `${SHOTS}/2058-perdida-${name}.png` });
      }
    });

    test('a day tapped opens its figures', async ({ page }) => {
      // that day's own tickets, asked for when it opens
      await page.route(/reports\/dashboard\?.*end=2026-11-30/, async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as Record<
          'tickets' | 'average_ticket',
          { value: number }
        >;
        body.tickets.value = 620;
        body.average_ticket.value = 13526;
        await route.fulfill({ response, json: body });
      });
      await openSummary(page);
      await points(page).first().click();
      const panel = page.getByRole('dialog', { name: 'Lunes 30 de noviembre' });
      await expect(rows(panel)).toHaveText([
        'Ventassin IVA$83,863.63',
        'Insumos$28,936.35',
        'Nómina$12,954.54',
        'Gastos$4,416.63',
        'Comisiones$1,409.09',
        'Utilidad$36,147.02',
        'Cuentas620',
        'Ticket promedio$135',
      ]);
      expect(await violations(page)).toEqual([]);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/2058-dia-${name}.png` });
    });
  });
}

/** Signs in on the page already there, so its address stays. */
async function openThere(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await goFinance(page);
  await expect(page.getByTestId('profit')).toBeVisible();
}

test.describe('the chart', () => {
  test('is reached and opened by keyboard, and says each day', async ({ page }) => {
    await openSummary(page);
    await expect(chart(page).getByRole('heading')).toHaveText('Ventas y utilidad por día');
    await expect(points(page)).toHaveCount(2);
    await expect(points(page).first()).toHaveAccessibleName(
      'Lun 30: ventas $83,864, utilidad $36,147',
    );
    // at rest it says the best day; with the focus, that day
    await expect(chart(page).locator('.board-lines b')).toHaveText(['$100,636', '$43,376']);
    await page.getByRole('button', { name: /Cuenta completa$/ }).focus();
    for (let n = 0; n < 6; n += 1) {
      await page.keyboard.press('Tab');
      if (
        await points(page)
          .first()
          .evaluate((e) => e === document.activeElement)
      )
        break;
    }
    await expect(points(page).first()).toBeFocused();
    await expect(chart(page).locator('.board-lines b')).toHaveText(['$83,864', '$36,147']);
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog', { name: 'Lunes 30 de noviembre' });
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(points(page).first()).toBeFocused();
  });

  test('a loss goes under the zero line, with its minus sign and its colour', async ({ page }) => {
    await changeStatement(page, lossWeek);
    await openSummary(page);
    const block = page.getByRole('button', { name: /Cuenta completa$/ });
    await expect(block).toContainText('Pérdida de operación');
    await expect(page.getByTestId('profit')).toHaveText('−$2,500');
    const loss = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--loss)';
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    });
    await expect(page.getByTestId('profit')).toHaveCSS('color', loss);
    await expect(figure(page, 'margin')).toHaveText('−1.4%');
    const label = chart(page).locator('.board-lines b.is-loss');
    await expect(label).toHaveText('−$15,000');
    await expect(label).toHaveCSS('color', loss);
    await expect(points(page).first()).toHaveAccessibleName(
      'Lun 30: ventas $83,864, pérdida −$15,000',
    );
    await animationsEnded(page);
    const zero = await chart(page).locator('.board-zero').boundingBox();
    const point = await chart(page).locator('i.is-loss').boundingBox();
    const plot = await page.getByTestId('chart').boundingBox();
    if (zero === null || point === null || plot === null) throw new Error('missing boxes');
    expect(point.y).toBeGreaterThan(zero.y + zero.height);
    expect(point.y + point.height).toBeLessThan(plot.y + plot.height);
    expect(await violations(page)).toEqual([]);
    await points(page).first().click();
    await expect(rows(page.getByRole('dialog')).filter({ hasText: 'Pérdida' })).toHaveText(
      'Pérdida de operación−$15,000',
    );
  });

  test('goes by week or by month in a longer period, with the dates in the panel', async ({
    page,
  }) => {
    await page.goto('/gerente?periodo=fechas&desde=2026-11-18&hasta=2026-12-02');
    await page.clock.setFixedTime(new Date('2026-12-03T12:00:00-06:00'));
    await openThere(page);
    await expect(chart(page).getByRole('heading')).toHaveText('Ventas y utilidad por semana');
    await expect(points(page)).toHaveCount(3);
    await expect(names(page)).toHaveText(['18–22 nov', '23–29 nov', '30 nov–2 dic']);
    await expect(points(page).last()).toHaveAccessibleName(/^30 nov–2 dic: ventas/);
    await cost(page, 'payroll').click();
    await expect(rows(page.getByRole('dialog')).nth(2)).toContainText('30 nov–2 dic');
    await page.keyboard.press('Escape');
    await points(page).first().click();
    await expect(page.getByRole('dialog', { name: '18 – 22 nov 2026' })).toBeVisible();
    await page.keyboard.press('Escape');
    await pickPeriod(page, 'Este año');
    await expect(chart(page).getByRole('heading')).toHaveText('Ventas y utilidad por mes');
    await points(page).last().click();
    await expect(page.getByRole('dialog', { name: '1 – 3 dic 2026' })).toBeVisible();
    await page.keyboard.press('Escape');
    await points(page).first().click();
    await expect(page.getByRole('dialog', { name: 'Enero 2026' })).toBeVisible();
  });

  test('one day alone has no chart', async ({ page }) => {
    await openSummary(page);
    await pickPeriod(page, 'Hoy');
    await expect(ring(page)).toBeVisible();
    await expect(chart(page)).toHaveCount(0);
  });

  test('is drawn as it loads, and is just there with reduced motion', async ({ page }) => {
    await openSummary(page);
    const lines = chart(page).locator('.board-lines');
    await expect(lines).toHaveCSS('animation-name', 'board-draw');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(lines).toHaveCSS('animation-name', 'none');
  });
});

test.describe('the costs', () => {
  test('each one opens what it is made of', async ({ page }) => {
    await openSummary(page);
    for (const [key, name, lines] of [
      ['supplies', 'Insumos', ['Costo de insumos$62,800', 'Merma$860', 'Total$63,660']],
      ['payroll', 'Nómina', ['Lun 30$12,954.54', 'Hoy$15,545.46', 'Total$28,500']],
      [
        'expenses',
        'Gastos',
        ['Renta$7,000', 'Luz, agua y gas$1,516.62', 'Mantenimiento$1,200', 'Total$9,716.62'],
      ],
    ] as const) {
      await cost(page, key).click();
      const panel = page.getByRole('dialog', { name, exact: true });
      await expect(rows(panel)).toHaveText([...lines]);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(cost(page, key)).toBeFocused();
    }
  });

  test('take the colours of Ajustes, and the starting ones when those fail', async ({ page }) => {
    const swatch = cost(page, 'supplies').locator('i');
    await page.route('**/v1/settings', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { chart_colors: Record<string, string> };
      body.chart_colors.supplies = 'lima';
      await route.fulfill({ response, json: body });
    });
    await openSummary(page);
    await expect(swatch).toHaveAttribute('style', /--palette-lima/);
    await page.unroute('**/v1/settings');
    await page.route('**/v1/settings', (route) => route.fulfill(SERVER_ERROR));
    await pickPeriod(page, 'Este mes');
    await expect(swatch).toHaveAttribute('style', /--palette-naranja/);
  });

  test('a cost of nothing has no slice, and one under 1% never says 0%', async ({ page }) => {
    await changeStatement(page, ({ total: { lines } }) => {
      lines.net_profit += lines.expenses + lines.card_fees - 100;
      Object.assign(lines, { expenses: 0, expenses_by_category: [], card_fees: 100 });
    });
    await openSummary(page);
    await expect(cost(page, 'expenses')).toHaveText('Gastos0%$0');
    await expect(cost(page, 'fees')).toHaveText('Comisiones<1%$1');
    await expect(ring(page).locator('circle[data-part]')).toHaveCount(3);
  });

  test('a surplus bigger than the supplies says no percents', async ({ page }) => {
    await changeStatement(page, ({ total: { lines } }) => {
      lines.net_profit += lines.cost_of_goods + lines.waste_value + 50_000;
      Object.assign(lines, { cost_of_goods: 0, waste_value: 0, inventory_shortage: -50_000 });
    });
    await openSummary(page);
    await expect(cost(page, 'supplies')).toHaveText('Insumos−$500');
    await expect(ring(page)).not.toContainText('%');
    await expect(ring(page).locator('circle[data-part]')).toHaveCount(0);
  });
});

test('in Mes too the four figures are the income statement’s own', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-20T12:00:00-06:00'));
  // the mock says its demo week whatever the dates: a month has to have figures of its own
  await changeStatement(page, ({ total: { lines } }) => {
    for (const key of Object.keys(lines))
      if (typeof lines[key] === 'number') lines[key] = lines[key] * 4 + 37;
    // the costs are the sum of their lines, each with its 37 centavos
    lines.net_profit =
      lines.net_sales -
      lines.cost_of_goods -
      lines.waste_value -
      Number(lines.inventory_shortage) -
      lines.payroll -
      lines.expenses -
      lines.card_fees;
    lines.net_margin_pct = '43.0987';
  });
  await openSummary(page);
  const answer = page.waitForResponse(
    (r) => r.url().includes('income-statement') && r.url().includes('start=2026-12-01'),
  );
  await pickPeriod(page, 'Este mes');
  const { lines } = ((await (await answer).json()) as Statement).total;
  await expect(figure(page, 'sales')).toHaveText('$738,000');
  expect(pesos(await figure(page, 'sales').innerText())).toBe(whole(lines.net_sales));
  expect(pesos(await page.getByTestId('profit').innerText())).toBe(whole(lines.net_profit));
  expect(pesos(await figure(page, 'costs').innerText())).toBe(
    whole(lines.net_sales - lines.net_profit),
  );
  await expect(figure(page, 'margin')).toHaveText('43.1%');
});

test('without sales it says so, with no percent of nothing, and keeps the goals', async ({
  page,
}) => {
  await changeStatement(page, ({ total, periods }) => {
    for (const { lines } of [total, ...periods])
      Object.assign(lines, {
        net_sales: 0,
        cost_of_goods: 0,
        waste_value: 0,
        gross_profit: 0,
        card_fees: 0,
        net_profit: -lines.payroll - lines.expenses,
        net_margin_pct: null,
      });
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByText('Aún no hay ventas esta semana')).toBeVisible();
  await expect(page.getByTestId('profit')).toHaveCount(0);
  await expect(chart(page)).toHaveCount(0);
  await expect(ring(page)).toHaveCount(0);
  await expect(page.locator('.finance')).not.toContainText(/(?<![\d.])0(\.0)?%|NaN|Infinity/);
  // the rent and the payroll are still an account to see
  await page.getByRole('button', { name: 'Cuenta completa' }).click();
  await expect(page.locator('[data-row="net_profit"]')).toContainText('−$38,217');
  await expect(page.locator('[data-row="net_profit"]')).toContainText('—');
  await expect(page.getByRole('dialog')).not.toContainText(/NaN|Infinity/);
  await page.keyboard.press('Escape');
  // a goal is set before the week has sales (#1357)
  await page.getByRole('button', { name: 'Metas', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Metas de venta' })).toBeVisible();
});

test('the statement failing says so and retrying loads it', async ({ page }) => {
  let fail = true;
  await page.route('**/v1/finance/income-statement*', (route) =>
    fail ? route.fulfill(SERVER_ERROR) : route.continue(),
  );
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByRole('alert')).toHaveText('Algo falló');
  fail = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
});

test('the dashboard failing keeps the figures and offers a retry', async ({ page }) => {
  let fail = true;
  await page.route('**/v1/reports/dashboard*', (route) =>
    fail ? route.fulfill(SERVER_ERROR) : route.continue(),
  );
  await openSummary(page);
  await expect(chart(page)).toBeVisible();
  await expect(page.getByText('No pudimos cargar el detalle')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByRole('region', { name: 'Mayor utilidad' })).toBeVisible();
});

test('shows a skeleton while loading and a chip when offline', async ({ page, context }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route('**/v1/finance/income-statement*', async (route) => {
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

test('says what is missing to trust the figures, and opens where it is recorded', async ({
  page,
}) => {
  await openSummary(page);
  const missing = page.getByRole('region', { name: 'Para revisar' });
  await expect(missing).toContainText('3 pendientes');
  await expect(missing).toContainText('12 % de las ventas no tiene receta');
  // only the missing payroll is recorded in Finanzas: one "Capturar" of three
  await expect(missing.getByRole('button')).toHaveCount(1);
  await missing.getByRole('button', { name: /nómina/ }).click();
  await expect(page.getByRole('tab', { name: 'Gastos', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('one row of tabs, and under the board what was there', async ({ page }) => {
  await openSummary(page);
  await expect(page.getByRole('tab')).toHaveText([
    'Resumen',
    'Gastos',
    'Costos fijos',
    'Nómina',
    'El mes',
    'Terminales',
  ]);
  await expect(page.getByText(/por qué ganaste|contra la semana pasada/i)).toHaveCount(0);
  await expect(page.locator('.daily-entry')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Metas de venta' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dinero perdido' })).toBeVisible();
  // the best and the worst dish (#1112)
  await expect(page.getByRole('region', { name: 'Mayor utilidad' })).toContainText(
    /Tacos al pastor \(orden de 3\)dejó \$[\d,]+/,
  );
  await expect(page.getByRole('region', { name: 'Menor utilidad' })).toContainText('Agua mineral');
});

test('"+ Nuevo gasto" opens Gastos with the form open, once, whatever tab was last', async ({
  page,
}) => {
  await openSummary(page);
  await page.getByRole('tab', { name: 'Nómina' }).click();
  await page.getByRole('tab', { name: 'Resumen' }).click();
  await page.getByRole('button', { name: '+ Nuevo gasto' }).click();
  await expect(page.getByRole('dialog', { name: 'Nuevo gasto' })).toBeVisible();
  // the one-shot mark is gone: a reload does not open the form again
  expect(new URL(page.url()).searchParams.has('gasto')).toBe(false);
});
