import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import {
  cutFields,
  goFinance,
  openAccount,
  openSummary,
  outsideOf,
  pageOverflow,
  periodSelect,
  pickPeriod,
  type Statement,
  wideRowLines,
} from './finance-helpers';
import { animationsEnded } from './shell-helpers';

/**
 * Finanzas: two periods side by side, only when it is asked for (#2059), against the mock API.
 * The mock says the same figures for any dates, so each test gives the compared ones their own.
 * Read only. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-30T12:00:00-06:00'));
  await changeBefore(page, '9999', () => undefined);
});
// a request still on its way when a test ends must not fail it
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

const STATEMENT = '**/v1/finance/income-statement?*';
const startOf = (url: string) => new URL(url).searchParams.get('start') ?? '';
/** The figures of the statements that start before `date`, with nothing missing. */
const changeBefore = (page: Page, date: string, change: (body: Statement) => void) =>
  page.route(STATEMENT, async (route) => {
    if (startOf(route.request().url()) >= date) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as Statement;
    body.total.quality.missing_es = [];
    change(body);
    await route.fulfill({ response, json: body });
  });
/** Sales, costs and profit that add up. */
const setTotal = ({ total: { lines } }: Statement, sales: number, supplies: number) =>
  Object.assign(lines, {
    net_sales: sales,
    cost_of_goods: supplies,
    waste_value: 0,
    inventory_shortage: 0,
    gross_profit: sales - supplies,
    payroll: 0,
    expenses: 0,
    expenses_by_category: [],
    card_fees: 0,
    card_fees_by_terminal: [],
    net_profit: sales - supplies,
    net_margin_pct: (((sales - supplies) / sales) * 100).toFixed(4),
  });
const NOTHING = {
  net_sales: 0,
  cost_of_goods: 0,
  waste_value: 0,
  inventory_shortage: 0,
  gross_profit: 0,
  payroll: 0,
  expenses: 0,
  expenses_by_category: [],
  card_fees: 0,
  card_fees_by_terminal: [],
  net_profit: 0,
  net_margin_pct: null,
};
/** The first day that the statements from 28 December on say. */
const changeSince = (page: Page, date: string) =>
  page.route(STATEMENT, async (route) => {
    if (startOf(route.request().url()) < '2026-12-28') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Statement;
    body.total.quality.missing_es = [];
    body.data_since = date;
    return route.fulfill({ response, json: body });
  });
const setNothing = ({ total, periods }: Statement) => {
  for (const { lines } of [total, ...periods]) Object.assign(lines, NOTHING);
};

const from = (page: Page) => page.getByLabel('Desde', { exact: true });
const to = (page: Page) => page.getByLabel('Hasta', { exact: true });
const otherFrom = (page: Page) => page.getByLabel('Comparar desde');
const otherTo = (page: Page) => page.getByLabel('Comparar hasta');
const compareSelect = (page: Page) => page.getByRole('combobox', { name: 'Comparar con' });
const turnOn = (page: Page) => page.getByRole('button', { name: 'Comparar', exact: true });
const turnOff = (page: Page) => page.getByRole('button', { name: 'Quitar comparación' });
const profit = (page: Page) => page.locator('.board-block.is-profit .board-before');
const block = (page: Page, key: string) => page.locator(`[data-figure="${key}"] .board-before`);
const said = (page: Page) => page.locator('.board-before');
const note = (page: Page) => page.locator('.date-row [role="status"]');
const line = (page: Page) => page.getByTestId('before-line');

async function compare(page: Page): Promise<void> {
  await turnOn(page).click();
  await expect(compareSelect(page)).toBeVisible();
}
/** Signs in on the page already there, so its address stays. */
async function openThere(page: Page, query: string): Promise<void> {
  await page.goto(`/gerente?${query}`);
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await goFinance(page);
  await expect(page.getByTestId('profit')).toBeVisible();
}
/** What leaves its block, its card or the row of dates. */
const outside = (page: Page) =>
  outsideOf(page, '.board-block, .board-chart, .board-costs, .date-row');

test('C1: nothing is compared, nor asked for, until it is', async ({ page }) => {
  const starts: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('income-statement')) starts.push(startOf(r.url()));
  });
  await openSummary(page);
  await expect(turnOn(page)).toBeVisible();
  await expect(compareSelect(page)).toBeHidden();
  await expect(otherFrom(page)).toBeHidden();
  await expect(said(page)).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
  await expect(page.locator('.finance')).not.toContainText(/Antes|contra \d/);
  // the shortcut and its dates are in sight
  await expect(from(page)).toHaveValue('2026-12-28');
  await expect(to(page)).toHaveValue('2026-12-30');
  expect(starts).not.toContain('2026-12-21');
  await compare(page);
  await expect(otherFrom(page)).toHaveValue('2026-12-21');
  await expect(otherTo(page)).toHaveValue('2026-12-23');
  await expect(profit(page)).toHaveText(/^Antes \$/);
  expect(starts).toContain('2026-12-21');
});

test('C2: a whole month against another goes by total', async ({ page }) => {
  // November has 30 days and October 31
  await changeBefore(page, '2026-11-02', (body) => setTotal(body, 18_450_000, 10_497_662));
  await changeBefore(page, '2026-11-01', (body) => setTotal(body, 17_120_000, 9_120_000));
  await openSummary(page);
  await pickPeriod(page, 'Mes pasado');
  await expect(from(page)).toHaveValue('2026-11-01');
  await expect(to(page)).toHaveValue('2026-11-30');
  await compare(page);
  await expect(otherFrom(page)).toHaveValue('2026-10-01');
  await expect(otherTo(page)).toHaveValue('2026-10-31');
  // $184,500 and $79,523.38 against $171,200 and $80,000
  await expect(block(page, 'sales')).toHaveText('Antes $171,200 +$13,300');
  await expect(profit(page)).toHaveText('Antes $80,000 −$477');
  await expect(block(page, 'costs')).toHaveText('Antes $91,200 +$13,777');
  await expect(block(page, 'margin')).toHaveText('Antes 46.7% −3.6 puntos');
  await expect(note(page)).toHaveText('');
  await expect(page.locator('.finance')).not.toContainText(/\d por día/);
  // last year, November had as many days
  await compareSelect(page).selectOption({ label: 'Año pasado' });
  await expect(otherFrom(page)).toHaveValue('2025-11-01');
  await expect(otherTo(page)).toHaveValue('2025-11-30');
});

test('C3: 28 days against 31 go per day, and it says so', async ({ page }) => {
  await changeBefore(page, '2026-11-03', (body) => setTotal(body, 18_450_000, 10_497_662));
  await changeBefore(page, '2026-11-02', (body) => setTotal(body, 20_427_140, 10_000_000));
  await openThere(page, 'periodo=fechas&desde=2026-11-02&hasta=2026-11-29');
  await compare(page);
  await otherFrom(page).fill('2026-10-01');
  await otherTo(page).fill('2026-10-31');
  await expect(compareSelect(page)).toHaveValue('custom');
  await expect(note(page)).toHaveText('28 contra 31 días');
  // 184,500 / 28 is 6,589.29 a day; 204,271.40 / 31 is 6,589.40: eleven centavos are the same
  await expect(block(page, 'sales')).toHaveText('Antes $204,271 Igual');
  // 79,523.38 / 28 − 104,271.40 / 31 = 2,840.12 − 3,363.59
  await expect(profit(page)).toHaveText('Antes $104,271 −$523 por día');
  await expect(profit(page).locator('b')).toHaveClass('tone-bad');
  await openAccount(page);
  await expect(page.locator('.finance-table thead th')).toHaveText([
    'Concepto',
    'Importe',
    'Diferencia por día',
  ]);
  await expect(page.getByRole('dialog')).toContainText('28 contra 31 días');
  await expect(page.locator('[data-row="net_profit"] td').last()).toHaveText('−$523');
});

test('C4: a period with nothing recorded says "Sin datos", with no difference', async ({
  page,
}) => {
  await changeBefore(page, '2026-12-28', (body) => {
    setNothing(body);
    body.data_since = '2026-12-28';
  });
  await openSummary(page);
  await compare(page);
  await expect(note(page)).toHaveText('Sin datos: 21 – 23 dic 2026');
  await expect(said(page)).toHaveText(Array<string>(4).fill('Sin datos'));
  await expect(said(page).locator('b')).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
  await openAccount(page);
  const cells = page.locator('[data-row="net_sales"] td');
  await expect(cells.first()).toContainText('Sin datos');
  await expect(cells.last()).toHaveText('—');
});

test('a period that only had costs says it sold nothing, with no difference', async ({ page }) => {
  await changeBefore(page, '2026-12-28', ({ total }) => {
    Object.assign(total.lines, NOTHING, { expenses: 900_000, net_profit: -900_000 });
  });
  await openSummary(page);
  await compare(page);
  await expect(note(page)).toHaveText('Sin ventas: 21 – 23 dic 2026');
  await expect(said(page).locator('b')).toHaveCount(0);
});

test.describe('since when there is data (#2233)', () => {
  for (const [width, height] of [
    [1180, 820],
    [390, 844],
    [320, 640],
  ] as const)
    test(`C1: a month that began before it says the date and no difference, at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await changeBefore(page, '2026-12-01', (body) => {
        setTotal(body, 9_000_000, 3_000_000);
        body.data_since = '2026-11-15';
        // only one notice: not the payroll too
        body.total.quality.missing_es = ['Falta la nómina del 15 al 30 de noviembre'];
      });
      await openSummary(page);
      await pickPeriod(page, 'Este mes');
      await compare(page);
      await expect(note(page)).toHaveText('Datos desde el 15 nov');
      await expect(said(page)).toHaveText(Array<string>(4).fill('Antes —'));
      await expect(said(page).locator('b')).toHaveCount(0);
      await expect(line(page)).toHaveCount(0);
      await expect(otherFrom(page)).toHaveValue('2026-11-01');
      await animationsEnded(page);
      expect(await outside(page)).toEqual([]);
      expect(await cutFields(page)).toEqual([]);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      const shot = async (what: string) => {
        if (SHOTS !== undefined)
          await page.screenshot({ path: `${SHOTS}/2233-${what}-${width}.png` });
      };
      await shot('datos-desde');
      await openAccount(page);
      await expect(page.getByRole('dialog')).toContainText('Datos desde el 15 nov');
      const table = page.locator('.finance-table');
      await expect(table.locator('[data-row="net_sales"] td').first()).toContainText('Antes —');
      for (const row of ['net_sales', 'net_profit'])
        await expect(table.locator(`[data-row="${row}"] td`).last()).toHaveText('—');
      await expect(table).not.toContainText(/Antes [$−]|[+−]\$/);
      await shot('cuenta');
    });

  for (const [what, date, costs, notice] of [
    ['closed inside the history', '2026-11-15', 0, 'Sin ventas: 21 – 23 dic 2026'],
    ['only costs, before the first sale', '2026-12-28', 900_000, 'Sin ventas: 21 – 23 dic 2026'],
  ] as const)
    test(`C3: ${what}, it says it sold nothing and never compares with zero`, async ({ page }) => {
      await changeBefore(page, '2026-12-28', (body) => {
        setNothing(body);
        Object.assign(body.total.lines, { payroll: costs, net_profit: -costs });
        body.data_since = date;
      });
      await changeSince(page, date);
      await openSummary(page);
      await compare(page);
      await expect(note(page)).toHaveText(notice);
      await expect(said(page)).toHaveText(Array<string>(4).fill('Antes —'));
      await expect(page.locator('.finance')).not.toContainText('Sin datos');
      await expect(line(page)).toHaveCount(0);
    });

  test('C5: a branch that opened in between blocks "Todas", not another branch', async ({
    page,
  }) => {
    // the statement of the first period counts it; the compared one ended before it opened
    await changeBefore(page, '2026-12-28', (body) => {
      setTotal(body, 10_000_000, 3_000_000);
      body.data_since = '2026-12-01';
    });
    await changeSince(page, '2026-12-28');
    await page.route(/income-statement\?.*location_id=/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as Statement;
      body.total.quality.missing_es = [];
      body.data_since = '2026-12-01';
      await route.fulfill({ response, json: body });
    });
    await openSummary(page);
    await compare(page);
    await expect(note(page)).toHaveText('Datos desde el 28 dic');
    await expect(said(page).locator('b')).toHaveCount(0);
    await page.getByLabel('Sucursal', { exact: true }).selectOption({ index: 1 });
    await expect(profit(page)).toHaveText(/^Antes \$/);
    await expect(note(page)).toBeEmpty();
  });

  for (const since of [null, undefined])
    test(`C6: ${since === null ? 'with nothing recorded' : 'an API without the date'} it is as before`, async ({
      page,
    }) => {
      await page.route(STATEMENT, async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as Statement;
        if (startOf(route.request().url()) < '2026-12-28') setNothing(body);
        if (since === null) body.data_since = null;
        else delete body.data_since;
        await route.fulfill({ response, json: body });
      });
      await openSummary(page);
      await compare(page);
      await expect(note(page)).toHaveText('Sin datos: 21 – 23 dic 2026');
      await expect(said(page)).toHaveText(Array<string>(4).fill('Sin datos'));
    });
});

test.describe('missing payroll (#2234)', () => {
  const now = 'Falta la nómina del 28 de diciembre';
  const before = 'Falta la nómina de Norte del 21 al 22 de diciembre';
  const accountChange = (page: Page) => page.locator('[data-row="net_profit"] td').last();

  async function checkNeutralChange(page: Page, change: string, warning: string) {
    await expect(note(page)).toHaveText(warning);
    await animationsEnded(page);
    await expect(profit(page).locator('b')).toHaveText(change);
    const ink = await block(page, 'sales')
      .locator('b')
      .evaluate((el) => getComputedStyle(el).color);
    await expect(profit(page).locator('b')).toHaveCSS('color', ink);
    if (SHOTS !== undefined)
      await page.screenshot({
        path: `${SHOTS}/2234-nomina-${page.viewportSize()?.width ?? 0}.png`,
      });
    await openAccount(page);
    await expect(page.getByRole('dialog')).toContainText(warning);
    await expect(accountChange(page)).toHaveText(change);
    await expect(accountChange(page)).toHaveCSS('color', ink);
    await page.keyboard.press('Escape');
    await animationsEnded(page);
  }

  test('C1, C6: only this period, and Para revisar stays when turned off', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await changeBefore(page, '9999', ({ total }) => total.quality.missing_es.push(now));
    await changeBefore(page, '2026-12-28', (body) => setTotal(body, 10_000_000, 3_000_000));
    await openSummary(page);
    const review = page.getByRole('region', { name: 'Para revisar' });
    await expect(review.getByText(now)).toBeVisible();
    await expect(note(page)).toBeEmpty();
    await compare(page);
    await checkNeutralChange(page, '+$9,523', 'Falta nómina: 28 – 30 dic 2026');
    await turnOff(page).click();
    await expect(page.getByText(/Falta nómina/)).toHaveCount(0);
    await expect(review.getByRole('button', { name: `Capturar: ${now}` })).toBeVisible();
  });

  test('C2, C5, C4: one location before, then a different period with payroll', async ({
    page,
  }) => {
    await changeBefore(page, '2026-12-28', (body) => {
      setTotal(body, 10_000_000, 2_000_000);
      body.total.quality.missing_es = [before];
    });
    await changeBefore(page, '2026-01-01', (body) => {
      setTotal(body, 10_000_000, 2_000_000);
      body.total.quality.missing_es = ['Falta el recibo de nómina'];
    });
    await openSummary(page);
    await expect(page.getByLabel('Sucursal', { exact: true })).toHaveValue('');
    await compare(page);
    await checkNeutralChange(page, '−$477', 'Falta nómina: 21 – 23 dic 2026');
    await compareSelect(page).selectOption({ label: 'Año pasado' });
    await expect(profit(page).locator('b')).toHaveClass('tone-bad');
    await expect(note(page)).toBeEmpty();
    await openAccount(page);
    await expect(accountChange(page)).toHaveClass(/tone-bad/);
  });

  test('C3, C7: both periods in one readable status at 320 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await changeBefore(page, '9999', ({ total }) => total.quality.missing_es.push(now));
    await changeBefore(page, '2026-12-28', (body) => {
      setTotal(body, 10_000_000, 3_000_000);
      body.total.quality.missing_es = [before];
    });
    await openSummary(page);
    await compare(page);
    const status = page.getByRole('status').filter({ hasText: 'Falta nómina' });
    await expect(status).toHaveText('Falta nómina: 28 – 30 dic 2026 y 21 – 23 dic 2026');
    await animationsEnded(page);
    await status.scrollIntoViewIfNeeded();
    await expect(status).toBeInViewport({ ratio: 1 });
    await expect(page.getByText(/Falta nómina/)).toHaveCount(1);
    await expect(profit(page).locator('b')).toHaveText('+$9,523');
    await expect(profit(page).locator('b')).not.toHaveClass(/tone-/);
    expect(
      await status.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
      ),
    ).toBe(true);
    expect(await outside(page)).toEqual([]);
    expect(await cutFields(page)).toEqual([]);
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
  });
});

test('sales without costs compare only the sales (#1374)', async ({ page }) => {
  await changeBefore(page, '2026-12-28', ({ total }) => {
    Object.assign(total.lines, { cost_of_goods: 0, card_fees: 0 });
    total.quality.missing_es = [
      'Falta la nómina del 21 al 23 de diciembre',
      'Sin costo de lo vendido ni comisiones del 21 al 23 de diciembre (ventas importadas de Soft Restaurant)',
    ];
  });
  await openSummary(page);
  await compare(page);
  await expect(note(page)).toHaveText('Sin costos: 21 – 23 dic 2026');
  await expect(block(page, 'sales')).toHaveText(/^Antes \$/);
  await expect(profit(page)).toHaveText('Sin datos');
  await expect(block(page, 'costs')).toHaveText('Sin datos');
  await expect(line(page)).toHaveCount(1);
  await openAccount(page);
  await expect(page.locator('[data-row="net_sales"] td').last()).toHaveText('Igual');
  await expect(page.locator('[data-row="payroll"] td').last()).toHaveText('—');
});

test('sales without costs on this side compare only the sales too', async ({ page }) => {
  await page.route(STATEMENT, async (route) => {
    if (startOf(route.request().url()) < '2026-12-28') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Statement;
    Object.assign(body.total.lines, { cost_of_goods: 0, card_fees: 0 });
    body.total.quality.missing_es = [
      'Sin costo de lo vendido ni comisiones del 28 al 30 de diciembre (ventas importadas de Soft Restaurant)',
    ];
    return route.fulfill({ response, json: body });
  });
  await openSummary(page);
  await compare(page);
  await expect(note(page)).toHaveText('Sin costos: 28 – 30 dic 2026');
  await expect(block(page, 'sales')).toHaveText(/^Antes \$/);
  await expect(profit(page)).toHaveText('Sin datos');
});

test('C5: an end before the start is not asked for, and its field says so', async ({ page }) => {
  await openThere(page, 'periodo=fechas&desde=2026-12-10&hasta=2026-12-20');
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/v1/')) asked.push(r.url());
  });
  await to(page).fill('2026-12-09');
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText('La fecha final no puede ser anterior a la inicial');
  await expect(to(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(to(page)).toHaveAccessibleDescription(await alert.innerText());
  await expect(from(page)).toHaveAttribute('aria-invalid', 'false');
  expect(asked).toEqual([]);
  expect(new URL(page.url()).searchParams.get('hasta')).toBe('2026-12-20');
  await to(page).fill('2026-12-31');
  await expect(alert).toHaveText('No se pueden elegir fechas futuras');
  await from(page).fill('2025-12-01');
  await to(page).fill('2026-12-30');
  await expect(alert).toHaveText('Elige 366 días como máximo');
  expect(asked).toEqual([]);
  await from(page).fill('2025-12-30');
  await expect(alert).toHaveCount(0);
  await expect.poll(() => asked.some((u) => u.includes('start=2025-12-30'))).toBe(true);
  // the other period has the same rules
  await compare(page);
  await expect(profit(page)).toHaveText(/\$/);
  asked.length = 0;
  await otherTo(page).fill('2020-01-01');
  await expect(otherTo(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(alert).toHaveText('La fecha final no puede ser anterior a la inicial');
  expect(asked).toEqual([]);
});

test('C6: turned off, the options fold and the page is as it began', async ({ page }) => {
  await openSummary(page);
  await animationsEnded(page);
  const finance = page.locator('.finance');
  const before = { text: await finance.innerText(), url: page.url() };
  const boxes = () =>
    page
      .locator('.board-block, .board-charts > *, .date-row')
      .evaluateAll((all) => all.map((e) => JSON.stringify(e.getBoundingClientRect())));
  const at = await boxes();
  await compare(page);
  await expect(profit(page)).toHaveText(/\$/);
  await expect(turnOff(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(compareSelect(page)).toBeHidden();
  await animationsEnded(page);
  await expect(turnOn(page)).toBeFocused();
  expect(await finance.innerText()).toBe(before.text);
  expect(page.url()).toBe(before.url);
  expect(await boxes()).toEqual(at);
});

test('the options take 0.4 s to unfold, and none with reduced motion', async ({ page }) => {
  await openSummary(page);
  const more = page.locator('.date-row-more');
  await expect(more).toHaveCSS('transition-duration', '0.4s');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // the whole app's rule: a hundredth of a millisecond
  await expect(more).toHaveCSS('transition-duration', /^(1e-05|0\.00001)s$/);
  await compare(page);
  await expect(line(page)).toHaveCSS('animation-name', 'none');
});

test('the figures stay while the other period is read, and a slow answer never lands on a new choice', async ({
  page,
}) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  await changeBefore(page, '2025-12-31', (body) => setTotal(body, 2_000_000, 1_000_000));
  await page.route(STATEMENT, async (route) => {
    if (startOf(route.request().url()) !== '2026-12-21') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as Statement;
    body.total.quality.missing_es = [];
    setTotal(body, 9_900_000, 900_000);
    await gate;
    await route.fulfill({ response, json: body });
  });
  await openSummary(page);
  await compare(page);
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
  await expect(profit(page)).toHaveText('Antes …');
  // The live region must already exist when the comparison arrives.
  await expect(page.locator('.date-row').getByRole('status')).toHaveCount(1);
  await compareSelect(page).selectOption({ label: 'Año pasado' });
  await expect(block(page, 'sales')).toContainText('Antes $20,000');
  const late = page.waitForResponse((r) => startOf(r.url()) === '2026-12-21');
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  await expect(block(page, 'sales')).toContainText('Antes $20,000');
  await expect(otherFrom(page)).toHaveValue('2025-12-29');
});

test('the other period failing keeps the figures and offers a retry', async ({ page }) => {
  let fail = true;
  await page.route(STATEMENT, (route) =>
    fail && startOf(route.request().url()) === '2026-12-21'
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
        })
      : route.fallback(),
  );
  await openSummary(page);
  await compare(page);
  await expect(page.getByText('No pudimos cargar el detalle')).toBeVisible();
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
  await expect(said(page)).toHaveCount(0);
  fail = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(profit(page)).toHaveText(/^Antes \$/);
});

test('"Elegir fechas" goes to the first date with the ones on screen', async ({ page }) => {
  await openSummary(page);
  await pickPeriod(page, 'Elegir fechas');
  await expect(from(page)).toBeFocused();
  await expect(from(page)).toHaveValue('2026-12-28');
  // a date typed on a shortcut makes it chosen dates
  await pickPeriod(page, 'Este mes');
  await expect(from(page)).toHaveValue('2026-12-01');
  await from(page).fill('2026-12-02');
  await expect(periodSelect(page)).toHaveValue('custom');
});

test('the dashed line names only the days it draws', async ({ page }) => {
  // 10 days against 14: the last four are in "Antes", per day, but have no place in the chart
  await openThere(
    page,
    'periodo=fechas&desde=2026-12-10&hasta=2026-12-19&comparar=otras&contra=2026-11-01&contrahasta=2026-11-14',
  );
  await expect(page.locator('.board-chart-head .is-before')).toHaveText('Ventas, 1 – 10 nov 2026');
  await expect(note(page)).toContainText('10');
});

test('the dashed line says the dates of each week, and its panel too', async ({ page }) => {
  await openSummary(page);
  await pickPeriod(page, 'Este mes');
  await compare(page);
  await expect(otherTo(page)).toHaveValue('2026-11-30');
  await expect(line(page)).toHaveCount(1);
  const chart = page.getByRole('region', { name: 'Ventas y utilidad por semana' });
  await expect(chart.locator('.board-chart-head .is-before')).toHaveText('Ventas, 1 – 30 nov 2026');
  await expect(chart.getByRole('button').last()).toHaveAccessibleName(
    /^28–30 dic: ventas \$[\d,]+, utilidad \$[\d,]+\. Antes, 28–30 nov: ventas \$[\d,]+$/,
  );
  await chart.getByRole('button').nth(1).click();
  const panel = page.getByRole('dialog', { name: '7 – 13 dic 2026' });
  await expect(panel.locator('.board-rows > div').nth(1)).toContainText('Ventas antes7–13 nov$');
});

test.describe('a browser in another timezone', () => {
  test.use({ timezoneId: 'Asia/Tokyo' });
  test('goes by the business day, which changes at 05:00 in the restaurant', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-30T04:59:00-06:00'));
    await openSummary(page);
    await expect(to(page)).toHaveValue('2026-12-29');
    await compare(page);
    await expect(otherFrom(page)).toHaveValue('2026-12-21');
    await expect(otherTo(page)).toHaveValue('2026-12-22');
    await pickPeriod(page, 'Este mes');
    await expect(otherFrom(page)).toHaveValue('2026-11-01');
    await expect(otherTo(page)).toHaveValue('2026-11-29');
  });
});

for (const [name, size] of [
  ['small-phone', { width: 320, height: 640 }],
  ['android', { width: 360, height: 740 }],
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`comparing at ${name}`, () => {
    test.use({ viewport: size });
    test('everything fits, per day and in millions too', async ({ page }) => {
      await page.route(STATEMENT, async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as Statement;
        const times = startOf(route.request().url()) < '2026-11-02' ? 80 : 100;
        body.total.quality.missing_es = [];
        for (const { lines } of [body.total, ...body.periods])
          for (const key of Object.keys(lines))
            if (typeof lines[key] === 'number') lines[key] = lines[key] * times;
        await route.fulfill({ response, json: body });
      });
      await openThere(
        page,
        'periodo=fechas&desde=2026-11-02&hasta=2026-11-29&comparar=otras&contra=2026-10-01&contrahasta=2026-10-31',
      );
      await expect(profit(page)).toContainText('por día');
      await expect(profit(page).locator('b')).toHaveClass('tone-good');
      await animationsEnded(page);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
      expect(await outside(page)).toEqual([]);
      expect(await cutFields(page)).toEqual([]);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await openAccount(page);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });

    test('pictures of the page off, on and by month', async ({ page }) => {
      await changeBefore(page, '2026-01-01', (body) => {
        for (const { lines } of [body.total, ...body.periods])
          Object.assign(lines, {
            net_sales: Math.round(lines.net_sales * 0.9),
            net_profit: Math.round(lines.net_profit * 0.8),
          });
      });
      await openSummary(page);
      const shot = async (what: string) => {
        await animationsEnded(page);
        if (name === 'tablet') {
          // one line, off and on: "+ Nuevo gasto" does not jump when the comparison is turned on
          const tops = await page
            .locator('.date-row-toggle, .date-row-end')
            .evaluateAll((e) => e.map((x) => Math.round(x.getBoundingClientRect().top)));
          expect(new Set(tops).size).toBe(1);
          expect(await wideRowLines(page)).toBe(1);
        }
        expect(await outside(page)).toEqual([]);
        expect(await cutFields(page)).toEqual([]);
        if (SHOTS !== undefined)
          await page.screenshot({ path: `${SHOTS}/2059-${what}-${name}.png` });
      };
      await shot('apagado');
      await compare(page);
      await expect(profit(page)).toHaveText(/\$/);
      await shot('semana');
      await pickPeriod(page, 'Este año');
      await compareSelect(page).selectOption({ label: 'Año pasado' });
      await expect(profit(page)).toHaveText(/\$/);
      await expect(line(page)).toHaveCount(1);
      await shot('anio');
      await openAccount(page);
      await shot('cuenta');
    });
  });
}
