import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { goFinance, openAccount, viewPill } from './finance-helpers';
import { animationsEnded } from './shell-helpers';

/**
 * Finanzas: any period against any other (#1373), only when it is asked for (#2058), with the mock API. Read only. The demo day is
 * Tuesday 2026-12-01. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

/** Signs in on the page already there, so its address stays. */
async function enterFinance(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await goFinance(page);
  await expect(page.getByTestId('profit')).toBeVisible();
}

async function openFinance(page: Page, query = ''): Promise<void> {
  await page.goto(query === '' ? '/gerente' : `/gerente?${query}`);
  await enterFinance(page);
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
      ).toBeVisible();
      await expect(panel(page).getByRole('radio', { name: 'Nada' })).toBeChecked();
      const lastYear = panel(page).getByRole('radio', {
        name: 'Mismo periodo del año pasado 1 ene – 1 dic 2025',
      });
      await lastYear.check();
      await shot(page, `panel-year-${name}`);
      await panel(page).getByRole('button', { name: 'Aplicar' }).click();

      await expect(viewPill(page)).toHaveAccessibleName('Ver Año');
      await expect(comparePill(page)).toHaveAccessibleName('Comparar con Año pasado');
      expect(new URL(page.url()).searchParams.get('periodo')).toBe('anio');
      expect(new URL(page.url()).searchParams.get('comparar')).toBe('anio');
      await expect(page.getByText('1 ene – 1 dic 2026')).toBeVisible();
      await expect(page.getByText('Ventas netas por mes')).toBeVisible();
      await expect(page.getByTestId('chart-key')).toHaveText('20252026');
      await expect(page.locator('.finance-cmp-col')).toHaveCount(12);
      await expect(page.getByTestId('chart-days').locator('li').first()).toContainText(
        /^Ene: \$[\d,]+, 2025: \$[\d,]+, subió/,
      );
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await clipped(page)).toEqual([]);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await shot(page, `year-vs-last-year-${name}`);

      await openAccount(page);
      expect(await page.locator('.finance-table thead th').allTextContents()).toEqual([
        'Concepto',
        '2026',
        'Efecto',
      ]);
      await expect(page.locator('[data-row="net_sales"]')).toContainText(/2025: *2025 \$[\d,]+/);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `desglose-year-${name}`);

      await page.reload();
      await enterFinance(page);
      await page.getByRole('button', { name: 'Cerrar' }).click();
      await expect(viewPill(page)).toHaveAccessibleName('Ver Año');
      await expect(comparePill(page)).toHaveAccessibleName('Comparar con Año pasado');
    });

    for (const [mode, radio, was] of [
      ['previous', 'Periodo anterior', '1 – 15 oct 2026'],
      ['year', 'Mismo periodo del año pasado', '2025'],
      ['other', 'Otras fechas', '1 – 15 nov 2024'],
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
        await panel(page).getByRole('button', { name: 'Aplicar' }).click();
        await expect(page.getByTestId('chart-key')).toContainText(was);
        await expect(page.getByText('Ventas netas por semana')).toBeVisible();
        await expect(page.locator('.finance-cmp-col')).toHaveCount(3);
        expect(await spilled(page)).toBe(0);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await shot(page, `custom-vs-${mode}-${name}`);
      });
    }

    test('by week up to 14 weeks', async ({ page }) => {
      await soldLessBefore2026(page);
      await openFinance(page, 'periodo=fechas&desde=2026-09-01&hasta=2026-11-30&comparar=anio');
      await expect(page.getByText('Ventas netas por semana')).toBeVisible();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await clipped(page)).toEqual([]);
      await shot(page, `by-week-${name}`);
    });

    test('a week against the one before, beside its goals', async ({ page }) => {
      await openFinance(page, 'comparar=anterior');
      await expect(page.locator('.finance-cmp-col')).toHaveCount(2);
      await expect(page.getByTestId('chart-key')).toHaveText('Semana pasadaEsta semana');
      await expect(page.locator('.finance-bar-goal').first()).toBeVisible();
      expect(await clipped(page)).toEqual([]);
      await shot(page, `week-vs-previous-${name}`);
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

    test('compares only net sales, and says why', async ({ page }) => {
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
        '2025 no tiene costos. Esas ventas vienen de Soft Restaurant, así que solo comparamos ventas.',
      );
      // the profit of a year without costs is not drawn beside this one
      await page.getByRole('button', { name: 'Utilidad', exact: true }).click();
      await expect(page.locator('.finance-cmp-fill.is-past')).toHaveCount(0);
      await expect(page.getByTestId('chart-key')).toHaveCount(0);
      await page.getByRole('button', { name: 'Ventas', exact: true }).click();
      await expect(page.locator('.finance-cmp-fill.is-past')).toHaveCount(12);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await shot(page, `no-costs-resumen-${name}`);

      await openAccount(page);
      await expect(page.locator('.finance-table thead th').last()).toHaveText('Cambio');
      for (const key of COST_ROWS) {
        const effect = page.locator(`[data-row="${key}"] td`).last();
        await expect(effect).toHaveText('—');
        await expect(effect).toHaveClass(/tone-neutral/);
        await expect(page.locator(`[data-row="${key}"] td`).first()).toContainText('sin dato');
      }
      await expect(page.locator('[data-row="net_sales"] td').last()).toHaveText(/^\+\$/);
      // this year keeps its own costs
      await expect(page.locator('[data-row="cost_of_goods"] td').first()).not.toContainText(/^\$0/);
      await expect(page.getByRole('dialog').locator('.finance-gap')).toBeVisible();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `no-costs-desglose-${name}`);
    });
  });
}

test('a compared period with only part of its days without costs says so', async ({ page }) => {
  await comparedStatement(page, (_, quality) => {
    quality.missing_es = [IMPORTED];
  });
  await openFinance(page, 'comparar=anterior');
  await expect(page.locator('.finance-gap')).toContainText(
    'Parte de la semana pasada no tiene costos.',
  );
  await openAccount(page);
  await expect(page.locator('[data-row="payroll"] td').last()).toHaveText('—');
});

test('a compared period without sales says so and compares nothing', async ({ page }) => {
  await comparedStatement(page, (lines) => {
    lines.net_sales = 0;
  });
  await openFinance(page, 'comparar=anterior');
  await expect(page.locator('.finance-gap')).toContainText(
    'La semana pasada: sin ventas en ese periodo.',
  );
  await expect(page.locator('.finance-cmp')).toHaveCount(0);
  await openAccount(page);
  await expect(page.locator('[data-row="net_sales"] td').last()).toHaveText('—');
  await expect(page.locator('.finance-table .tone-good, .finance-table .tone-bad')).toHaveCount(0);
});

test('a bad value in the address is Semana and compares nothing', async ({ page }) => {
  for (const query of [
    'periodo=fechas&desde=2026-02-30&hasta=2026-11-30&comparar=ayer',
    'periodo=fechas&desde=2025-01-01&hasta=2026-11-30&comparar=otras',
    'periodo=trimestre&comparar=otras&contra=2027-01-01',
  ]) {
    await openFinance(page, query);
    await expect(viewPill(page)).toHaveAccessibleName('Ver Semana');
    await expect(comparePill(page)).toHaveAccessibleName('Comparar con Nada');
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
  await expect(panel(page).getByRole('button', { name: 'Aplicar' })).toBeDisabled();
  await panel(page).getByLabel('Desde').fill('2025-12-01');
  await expect(panel(page).getByRole('button', { name: 'Aplicar' })).toBeEnabled();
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

test('nothing is compared until it is asked for; then the account says each effect', async ({
  page,
}) => {
  const starts = new Set<string | null>();
  page.on('request', (r) => {
    if (r.url().includes('income-statement') && !r.url().includes('2026-11-10'))
      starts.add(new URL(r.url()).searchParams.get('start'));
  });
  await openFinance(page);
  await expect(comparePill(page)).toHaveAccessibleName('Comparar con Nada');
  await expect(page.locator('.finance-cmp')).toHaveCount(0);
  await expect(page.locator('.finance')).not.toContainText('$171,200');
  expect(starts.has('2026-11-23')).toBe(false);

  await comparePill(page).click();
  await panel(page)
    .getByRole('radio', { name: /^Periodo anterior/ })
    .check();
  await panel(page).getByRole('button', { name: 'Aplicar' }).click();
  await expect(page.locator('.finance-cmp')).toBeVisible();
  // Monday 30 Nov to the 1st, and the same days one week before
  expect(starts.has('2026-11-23')).toBe(true);
  await openAccount(page);
  expect(flat(await page.getByTestId('breakdown').locator('tr').allInnerTexts())).toEqual([
    'Concepto Esta semana Efecto',
    'Ventas netas sin IVA 100.0% ventas $184,500 Semana pasada: antes $171,200 +$13,300',
    'Costo de insumos 34.0% ventas $62,800 Semana pasada: antes $56,500 −$6,300',
    'Merma 0.5% ventas $860 Semana pasada: antes $720 −$140',
    'Utilidad bruta 65.5% ventas $120,840 Semana pasada: antes $113,980 +$6,860',
    'Nómina 15.4% ventas $28,500 Semana pasada: antes $23,780 −$4,720',
    'Gastos fijos ▸ 4.6% ventas $8,517 Semana pasada: antes $8,517 $0',
    'Gastos variables ▸ 0.7% ventas $1,200 Semana pasada: antes $383 −$817',
    'Comisiones de tarjeta 1.7% ventas $3,100 Semana pasada: antes $2,300 −$800',
    'Utilidad de operación antes de impuestos 43.1% ventas $79,523 Semana pasada: antes $79,000 +$523',
  ]);
});
