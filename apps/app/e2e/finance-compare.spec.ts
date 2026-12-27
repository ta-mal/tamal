import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { viewPill } from './finance-helpers';
import { animationsEnded, navigation } from './shell-helpers';

/**
 * Finanzas: any period against any other (#1373), with the mock API. Read only. The demo day is
 * Tuesday 2026-12-01. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

async function goFinance(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await expect(navigation(page)).toBeVisible();
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) await direct.click();
  else {
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Finanzas/ })
      .click();
  }
  await expect(page.getByTestId('profit')).toBeVisible();
}

async function openFinance(page: Page, query = ''): Promise<void> {
  await page.goto(query === '' ? '/gerente' : `/gerente?${query}`);
  await goFinance(page);
}

// a request still on its way when a test ends must not fail it
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/**
 * The mock answers the same figures for any range: here what starts before 2026 sold 6% less, so a
 * comparison has something to say.
 */
async function soldLessBefore2026(page: Page): Promise<void> {
  await page.route(/\/v1\/(reports\/dashboard|finance\/income-statement)\?/, async (route) => {
    const res = await route.fetch();
    const start = new URL(route.request().url()).searchParams.get('start') ?? '';
    if (start >= '2026') {
      await route.fulfill({ response: res });
      return;
    }
    const body: unknown = JSON.parse(await res.text(), (key, value: unknown) =>
      typeof value === 'number' && (key === 'net_sales' || key === 'net_profit')
        ? Math.round(value * 0.94)
        : typeof value === 'object' && value !== null && key.startsWith('net_') && 'value' in value
          ? { ...value, value: Math.round(Number(value.value) * 0.94) }
          : value,
    );
    await route.fulfill({ response: res, json: body });
  });
}

const panel = (page: Page) => page.getByRole('dialog', { name: 'Periodo' });
const comparePill = (page: Page) => page.getByRole('button', { name: /^Comparar con / });
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** No name or figure of the chart is wider than its column, so none runs into the next one. */
const clipped = (page: Page) =>
  page
    .locator('.finance-cmp:not(.is-dense) .finance-cmp-col')
    .evaluateAll((columns) =>
      columns.flatMap((c) =>
        [...c.querySelectorAll('span:not([class*="plot"]):not([class*="fill"])')]
          .filter((t) => t.getBoundingClientRect().width > c.getBoundingClientRect().width + 1)
          .map((t) => t.textContent),
      ),
    );
/** The app scrolls inside its pane: a tall window shows the whole screen in the picture. */
/** No column's bars are wider than the column, so they never cover the next one's. */
const spilled = (page: Page) =>
  page
    .locator('.finance-cmp-col')
    .evaluateAll(
      (columns) =>
        columns.filter(
          (c) =>
            (c.querySelector('.finance-cmp-plot')?.getBoundingClientRect().width ?? 0) >
            c.getBoundingClientRect().width + 1,
        ).length,
    );
const shot = async (page: Page, name: string) => {
  const size = page.viewportSize();
  if (SHOTS === undefined || size === null) return;
  const dialog = await page.getByRole('dialog').count();
  if (dialog === 0) await page.setViewportSize({ width: size.width, height: 1900 });
  await page.screenshot({ path: `${SHOTS}/1373-${name}.png`, animations: 'disabled' });
  await page.setViewportSize(size);
};

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`comparing at ${name}`, () => {
    test.use({ viewport: size });

    test('a year against last year, said before it is applied and kept in the address', async ({
      page,
    }) => {
      await soldLessBefore2026(page);
      await openFinance(page);
      await shot(page, `default-${name}`);
      await viewPill(page).click();
      await panel(page).getByRole('button', { name: 'Año', exact: true }).click();
      await expect(panel(page)).toContainText('1 ene – 1 dic 2026');
      await expect(
        panel(page).getByRole('radio', { name: 'Periodo anterior 31 ene – 31 dic 2025' }),
      ).toBeChecked();
      const lastYear = panel(page).getByRole('radio', {
        name: 'Mismo periodo del año pasado 1 ene – 1 dic 2025',
      });
      await lastYear.check();
      await shot(page, `panel-year-${name}`);
      await panel(page).getByRole('button', { name: 'Ver comparación' }).click();

      await expect(viewPill(page)).toHaveAccessibleName('Ver Año');
      await expect(comparePill(page)).toHaveAccessibleName('Comparar con Año pasado');
      expect(new URL(page.url()).searchParams.get('periodo')).toBe('anio');
      expect(new URL(page.url()).searchParams.get('comparar')).toBe('anio');
      const hero = page.getByRole('region', { name: 'Utilidad de operación' });
      await expect(hero).toContainText('1 ene – 1 dic 2026');
      await expect(hero).toContainText('contra 2025');
      await expect(page.locator('[data-figure="sales"]')).toContainText('subió 6.4%');
      await expect(page.locator('[data-figure="sales"]')).toContainText('2025: $');
      await expect(page.getByText('Ventas netas por mes')).toBeVisible();
      await expect(page.getByTestId('chart-key')).toHaveText('20252026');
      await expect(page.locator('.finance-cmp-col')).toHaveCount(12);
      await expect(page.getByTestId('chart-days').locator('li').first()).toContainText(
        /^Ene: \$[\d,]+, 2025: \$[\d,]+, subió/,
      );
      // goals only in Semana and Mes
      await expect(page.getByTestId('chart-goals')).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await clipped(page)).toEqual([]);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await shot(page, `year-vs-last-year-${name}`);

      await page.getByRole('tab', { name: 'Desglose' }).click();
      await expect(page.locator('.finance-table thead th').nth(1)).toHaveText('2026');
      await expect(page.locator('.finance-table thead th').nth(3)).toHaveText('2025');
      await expect(page.getByRole('region', { name: 'Utilidad de operación' })).toContainText(
        'contra 2025',
      );
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `desglose-year-${name}`);

      await page.reload();
      await goFinance(page).catch(() => undefined);
      await expect(viewPill(page)).toHaveAccessibleName('Ver Año');
      await expect(comparePill(page)).toHaveAccessibleName('Comparar con Año pasado');
    });

    for (const [mode, radio, contra] of [
      ['previous', 'Periodo anterior', 'contra 1 – 15 oct 2026'],
      ['year', 'Mismo periodo del año pasado', 'contra 2025'],
      ['other', 'Otras fechas', 'contra 1 – 15 nov 2024'],
    ] as const) {
      test(`chosen dates against ${mode}`, async ({ page }) => {
        await soldLessBefore2026(page);
        await openFinance(page);
        await viewPill(page).click();
        await panel(page).getByRole('button', { name: 'Elegir fechas' }).click();
        await panel(page).getByLabel('Desde').fill('2026-11-01');
        await panel(page).getByLabel('Hasta').fill('2026-11-15');
        await panel(page)
          .getByRole('radio', { name: new RegExp(`^${radio}`) })
          .check();
        if (mode === 'other') {
          await panel(page).getByLabel('Empieza el').fill('2024-11-01');
          await expect(panel(page)).toContainText('Termina el 15 nov 2024: los mismos 15 días.');
        }
        await shot(page, `panel-custom-${mode}-${name}`);
        await panel(page).getByRole('button', { name: 'Ver comparación' }).click();
        const hero = page.getByRole('region', { name: 'Utilidad de operación' });
        await expect(hero).toContainText('1 – 15 nov 2026');
        await expect(hero).toContainText(contra);
        await expect(page.getByText('Ventas netas por día')).toBeVisible();
        await expect(page.locator('.finance-cmp-col')).toHaveCount(15);
        expect(await spilled(page)).toBe(0);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await shot(page, `custom-vs-${mode}-${name}`);
      });
    }

    test('by week up to 92 days, and a week against last year', async ({ page }) => {
      await soldLessBefore2026(page);
      await openFinance(page, 'periodo=fechas&desde=2026-09-01&hasta=2026-11-30&comparar=anio');
      await expect(page.getByText('Ventas netas por semana')).toBeVisible();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await clipped(page)).toEqual([]);
      await shot(page, `by-week-${name}`);
    });

    test('a year against the previous period has one bar per month and no second period', async ({
      page,
    }) => {
      await openFinance(page, 'periodo=anio');
      await expect(page.getByText('Ventas netas por mes')).toBeVisible();
      await expect(page.locator('.finance-cmp-col')).toHaveCount(12);
      await expect(page.getByTestId('chart-key')).toHaveCount(0);
      await expect(page.locator('.finance-cmp-fill.is-past')).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Utilidad de operación' })).toContainText(
        'contra 31 ene – 31 dic 2025',
      );
      expect(await clipped(page)).toEqual([]);
      await shot(page, `year-vs-previous-${name}`);
    });

    test('a week against last year keeps its goals', async ({ page }) => {
      await soldLessBefore2026(page);
      await openFinance(page, 'comparar=anio');
      await expect(page.locator('.finance-cmp-col')).toHaveCount(2);
      await expect(page.getByTestId('chart-key')).toContainText('Meta del día');
      await expect(page.locator('.finance-cmp-goal').first()).toBeVisible();
      await expect(page.getByTestId('chart-goals')).toHaveCount(0);
      expect(await clipped(page)).toEqual([]);
      await shot(page, `week-vs-year-${name}`);
    });
  });
}

/** The compared statement (it starts before `period` does) says what `change` leaves in it. */
async function comparedStatement(
  page: Page,
  change: (lines: Record<string, number>, quality: { missing_es: string[] }) => void,
  period = '2026-11-30',
): Promise<void> {
  await page.route('**/v1/finance/income-statement*', async (route) => {
    const res = await route.fetch();
    if ((new URL(route.request().url()).searchParams.get('start') ?? '') >= period) {
      await route.fulfill({ response: res });
      return;
    }
    const body = (await res.json()) as {
      total: { lines: Record<string, number>; quality: { missing_es: string[] } };
    };
    change(body.total.lines, body.total.quality);
    await route.fulfill({ response: res, json: body });
  });
}
const IMPORTED =
  'Sin costo de lo vendido ni comisiones del 1 al 15 de diciembre (ventas importadas de Soft Restaurant)';
const COST_ROWS = [
  'cost_of_goods',
  'waste_value',
  'gross_profit',
  'payroll',
  'fixed',
  'variable',
  'card_fees',
  'net_profit',
];

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`a compared period without costs at ${name}`, () => {
    test.use({ viewport: size });

    test('compares only net sales and the average ticket, and says why', async ({ page }) => {
      await comparedStatement(
        page,
        (lines, quality) => {
          lines.cost_of_goods = 0;
          lines.card_fees = 0;
          quality.missing_es = [IMPORTED];
        },
        '2026-01-01',
      );
      await openFinance(page, 'periodo=anio&comparar=anio');
      const notice = page.locator('.finance-gap');
      await expect(notice).toHaveText(
        '2025 no tiene costos. Esas ventas vienen de Soft Restaurant, así que solo comparamos ventas y ticket promedio.',
      );
      const hero = page.getByRole('region', { name: 'Utilidad de operación' });
      await expect(hero).toContainText('sin costos de 2025 para comparar');
      await expect(hero).not.toContainText('contra');
      for (const id of ['margin', 'prime']) {
        const figure = page.locator(`[data-figure="${id}"]`);
        await expect(figure).toContainText('Sin comparación');
        await expect(figure.locator('[data-tone]')).toHaveCount(0);
      }
      await expect(page.locator('[data-figure="sales"] [data-tone]')).toHaveCount(1);
      await expect(page.locator('[data-figure="ticket"] [data-tone]')).toHaveCount(1);
      // the profit of a year without costs is not drawn beside this one
      await page.getByRole('button', { name: 'Utilidad', exact: true }).click();
      await expect(page.locator('.finance-cmp-fill.is-past')).toHaveCount(0);
      await expect(page.getByTestId('chart-key')).toHaveCount(0);
      await page.getByRole('button', { name: 'Ventas', exact: true }).click();
      await expect(page.locator('.finance-cmp-fill.is-past')).toHaveCount(12);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await shot(page, `no-costs-resumen-${name}`);

      await page.getByRole('tab', { name: 'Desglose' }).click();
      await expect(page.locator('.finance-table thead th').last()).toHaveText('Cambio');
      for (const key of COST_ROWS) {
        const effect = page.locator(`[data-row="${key}"] td`).last();
        await expect(effect).toHaveText('—');
        await expect(effect).toHaveClass(/tone-neutral/);
        await expect(page.locator(`[data-row="${key}"] td.finance-previous`)).toHaveText(
          'sin dato',
        );
      }
      await expect(page.locator('[data-row="net_sales"] td').last()).toHaveText(/^\+\$/);
      // this year keeps its own costs
      await expect(page.locator('[data-row="cost_of_goods"] td').first()).not.toContainText(/^\$0/);
      await expect(page.locator('.finance-card').last()).not.toContainText(/\bantes\b/);
      await expect(notice).toBeVisible();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `no-costs-desglose-${name}`);
    });
  });
}

test('a compared period with only part of its days without costs says so', async ({ page }) => {
  await comparedStatement(page, (_, quality) => {
    quality.missing_es = [IMPORTED];
  });
  await openFinance(page);
  await expect(page.locator('.finance-gap')).toContainText(
    'Parte de la semana pasada no tiene costos.',
  );
  await expect(page.locator('[data-figure="margin"]')).toContainText('Sin comparación');
});

test('a compared period without sales says so and compares nothing', async ({ page }) => {
  await comparedStatement(page, (lines) => {
    lines.net_sales = 0;
  });
  await openFinance(page);
  await expect(page.locator('.finance-gap')).toContainText(
    'La semana pasada: sin ventas en ese periodo.',
  );
  await expect(page.getByRole('region', { name: 'Utilidad de operación' })).toContainText(
    'sin ventas en ese periodo',
  );
  await expect(page.locator('.finance-figure [data-tone]')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.locator('[data-row="net_sales"] td').last()).toHaveText('—');
  await expect(page.locator('.finance-table .tone-good, .finance-table .tone-bad')).toHaveCount(0);
});

test('a bad value in the address is Semana and Periodo anterior', async ({ page }) => {
  for (const query of [
    'periodo=fechas&desde=2026-02-30&hasta=2026-11-30&comparar=ayer',
    'periodo=fechas&desde=2025-01-01&hasta=2026-11-30&comparar=otras',
    'periodo=trimestre&comparar=otras&contra=2027-01-01',
  ]) {
    await openFinance(page, query);
    await expect(viewPill(page)).toHaveAccessibleName('Ver Semana');
    await expect(comparePill(page)).toHaveAccessibleName('Comparar con Periodo anterior');
    await expect(page.getByTestId('profit')).toHaveText('$79,523');
  }
});

test('the panel works from the keyboard and refuses dates it cannot ask for', async ({ page }) => {
  await openFinance(page);
  await viewPill(page).press('Enter');
  await panel(page).getByRole('button', { name: 'Elegir fechas' }).press('Space');
  await panel(page).getByLabel('Desde').fill('2025-11-30');
  await panel(page).getByLabel('Hasta').fill('2026-12-01');
  await expect(panel(page).getByRole('alert')).toHaveText('Elige 366 días como máximo.');
  await expect(panel(page).getByRole('button', { name: 'Ver comparación' })).toBeDisabled();
  await panel(page).getByLabel('Desde').fill('2025-12-01');
  await expect(panel(page).getByRole('button', { name: 'Ver comparación' })).toBeEnabled();
  await panel(page)
    .getByRole('radio', { name: /^Periodo anterior/ })
    .press('ArrowDown');
  await expect(panel(page).getByRole('radio', { name: /año pasado/ })).toBeChecked();
  // #1754: axe reads the colours of the moment; the sheet fading in reads as low contrast
  await animationsEnded(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(viewPill(page)).toHaveAccessibleName('Ver Semana');
});

const flat = (texts: string[]) => texts.map((t) => t.replace(/\s+/g, ' ').trim());

// Characterization: the default view (Semana, Periodo anterior) says what it said before #1373.
test('the default view keeps its figures and words', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFinance(page);
  const hero =
    'Utilidad de operación · lun 30 nov – mar 1 dic $79,523 43.1% de tus ventas · +$523 contra la semana pasada';
  await expect(page.locator('.finance-figure')).toHaveCount(4);
  expect(flat(await page.locator('.finance-hero').allInnerTexts())).toEqual([hero]);
  expect(flat(await page.locator('.finance-figure').allInnerTexts())).toEqual([
    'Ventas netas $184,500 ▲ subió 7.8% antes $171,200 · sin IVA',
    'Ticket promedio $141 ▲ subió 1.9% antes $138 · 1,312 cuentas',
    'Margen bruto 65.5% ▼ bajó 1.1 pts · Revisa antes 66.6%',
    'Costo primo 50.0% ▲ subió 2.7 pts lo normal: 55–65%',
  ]);
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
  expect(flat(await page.locator('.finance-hero').allInnerTexts())).toEqual([
    `${hero} Cómo se reparten tus ventas Insumos y merma 34.5% Nómina 15.4% Gastos 5.3% Comisiones 1.7% Utilidad 43.1%`,
  ]);
  expect(flat(await page.getByTestId('breakdown').locator('tr').allInnerTexts())).toEqual([
    'Concepto Esta semana % de ventas Semana pasada Efecto',
    'Ventas netas sin IVA $184,500 100.0% $171,200 +$13,300',
    'Costo de insumos $62,800 34.0% $56,500 −$6,300',
    'Merma $860 0.5% $720 −$140',
    'Utilidad bruta ventas − insumos − merma − faltantes $120,840 65.5% $113,980 +$6,860',
    'Nómina $28,500 15.4% $23,780 −$4,720',
    'Gastos fijos ▸ renta, luz, agua y gas $8,517 4.6% $8,517 $0',
    'Gastos variables ▸ mantenimiento $1,200 0.7% $383 −$817',
    'Comisiones de tarjeta $3,100 1.7% $2,300 −$800',
    'Utilidad de operación antes de impuestos $79,523 43.1% $79,000 +$523',
  ]);
});
