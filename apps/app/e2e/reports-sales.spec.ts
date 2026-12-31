import { AxeBuilder } from '@axe-core/playwright';
import type { Route } from '@playwright/test';
import { expect, type Page, test } from './base';
import { cutFields, outsideOf, pageOverflow, periodSelect, pickPeriod } from './finance-helpers';
import { animationsEnded, openPlace, signInDemo } from './shell-helpers';

/**
 * Reportes › Ventas in the back office (#2062). The mock has one bill, so the reports are answered
 * here from the days below, with the limits of the real server (`sales_report.py`): by day up to
 * 366 days; by hour, dish, waiter and payment method up to 7. Read only. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
const TODAY = '2026-12-30';

interface Day {
  bills: number;
  /** Each bill, in centavos. */
  each: number;
  refund?: number;
}
/** Monday sold 4 bills, Tuesday was closed and Wednesday (today) sold 3 and gave back a dish. */
const DAYS: Record<string, Day> = {
  '2026-12-28': { bills: 4, each: 25_050 },
  '2026-12-29': { bills: 0, each: 0 },
  '2026-12-30': { bills: 3, each: 30_000, refund: 8_500 },
  // the same weekdays of the week before
  '2026-12-21': { bills: 2, each: 40_000 },
  '2026-12-22': { bills: 1, each: 20_000 },
  '2026-12-23': { bills: 2, each: 10_000 },
};
const OLD: Day = { bills: 2, each: 15_000 };
type DayOf = (date: string) => Day;
const known: DayOf = (date) => DAYS[date] ?? OLD;

const row = (r: Record<string, unknown>) => ({
  key: 'total',
  label: 'Total',
  units: null,
  tickets: null,
  net_sales: 0,
  discounts: 0,
  voids_count: 0,
  voids_amount: 0,
  tips: null,
  dish_refunds: null,
  ...r,
});
function report(group: string, start: string, end: string, dayOf: DayOf) {
  const dates: string[] = [];
  for (let at = Date.parse(start); at <= Date.parse(end); at += 86_400_000)
    dates.push(new Date(at).toISOString().slice(0, 10));
  const days = dates.map((date) => ({ date, ...dayOf(date) }));
  const sum = (of: (d: Day) => number) => days.reduce((all, d) => all + of(d), 0);
  const [tickets, sales, refunds] = [
    sum((d) => d.bills),
    sum((d) => d.bills * d.each),
    sum((d) => d.refund ?? 0),
  ];
  const tips = tickets > 0 ? 2_000 : 0;
  const summary = {
    location_id: '00000000-0000-0000-0000-0000000000c1',
    start,
    end,
    group_by: group,
    total: row({ tickets, net_sales: sales, tips, dish_refunds: refunds }),
  };
  if (group === 'day') {
    const rows = days.map((d) =>
      row({
        key: d.date,
        label: d.date,
        tickets: d.bills,
        net_sales: d.bills * d.each,
        dish_refunds: d.refund ?? 0,
      }),
    );
    return { ...summary, rows };
  }
  if (group === 'payment_method' && tickets > 0) {
    const cash = Math.min(18_000, sales);
    const rows = [
      row({ key: 'cash', label: 'Efectivo', tickets: 1, net_sales: cash, tips, dish_refunds: 0 }),
    ];
    if (sales > cash)
      rows.push(
        row({
          key: 'card',
          label: 'Tarjeta',
          tickets,
          net_sales: sales - cash,
          tips: 0,
          dish_refunds: refunds,
        }),
      );
    return { ...summary, rows };
  }
  const rows =
    group === 'hour'
      ? days
          .filter((d) => d.bills > 0)
          .flatMap((d) => [
            row({
              key: `${d.date}T14:00`,
              label: '14:00',
              tickets: 1,
              net_sales: d.each,
              dish_refunds: d.refund ?? 0,
            }),
            row({
              key: `${d.date}T21:00`,
              label: '21:00',
              tickets: d.bills - 1,
              net_sales: d.each * (d.bills - 1),
              dish_refunds: 0,
            }),
          ])
      : tickets === 0
        ? []
        : group === 'staff'
          ? [
              row({
                key: 'ana',
                label: 'Ana',
                tickets: tickets - 1,
                net_sales: sales - 10_000,
                dish_refunds: refunds,
              }),
              row({ key: 'beto', label: 'Beto', tickets: 1, net_sales: 10_000, dish_refunds: 0 }),
            ]
          : [
              row({
                key: 'taco',
                label: 'Tacos al pastor (orden de 3)',
                units: '12.000000',
                net_sales: sales - 9_000,
                dish_refunds: refunds,
              }),
              row({
                key: 'barbacoa',
                label: 'Barbacoa',
                units: '0.750000',
                net_sales: 9_000,
                dish_refunds: 0,
              }),
            ];
  return { ...summary, rows };
}

const SALES = '**/v1/reports/sales?*';
/** Answers the reports; what the real server refuses is refused, and written down. */
async function serve(page: Page, dayOf: DayOf = known) {
  const seen = { asked: [] as URL[], refused: [] as string[] };
  await page.route(SALES, async (route) => {
    const url = new URL(route.request().url());
    seen.asked.push(url);
    const [group, start, end] = ['group_by', 'start', 'end'].map(
      (name) => url.searchParams.get(name) ?? '',
    ) as [string, string, string];
    const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
    if (
      !['day', 'hour', 'item', 'staff', 'payment_method'].includes(group) ||
      (group === 'item' && url.searchParams.get('item_refunds_by_date') !== 'true') ||
      !(days >= 1 && days <= (group === 'day' ? 366 : 7))
    ) {
      seen.refused.push(url.search);
      await route.fulfill({
        status: 422,
        json: {
          error: { code: 'validation_error', message: 'x', message_es: 'Pide menos días' },
        },
      });
      return;
    }
    await route.fulfill({ json: report(group, start, end, dayOf) });
  });
  return seen;
}
/** Each one once: the development build of React runs every read twice. */
const different = (asked: URL[]) => new Set(asked.map((u) => u.search)).size;
const startsOf = (asked: URL[]) => asked.map((u) => u.searchParams.get('start') ?? '');

const block = (page: Page, key: string) => page.locator(`[data-figure="${key}"]`);
const figure = (page: Page, key: string) => block(page, key).locator('strong');
const before = (page: Page, key: string) => block(page, key).locator('.board-before');
const table = (page: Page) => page.getByRole('table', { name: 'Ventas por' });
const rows = (page: Page) => table(page).locator('tbody tr');
const total = (page: Page) => table(page).locator('tfoot tr').last();
const chart = (page: Page, name: string) => page.getByRole('region', { name });
const by = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Ventas por' }).getByRole('button', { name });
const compareOn = (page: Page) => page.getByRole('button', { name: 'Comparar', exact: true });
const note = (page: Page) => page.locator('.date-row [role="status"]');
const limit = (page: Page) => page.locator('.sales-limit');

async function open(page: Page, query = '', who: 'dueño' | 'gerente' = 'dueño'): Promise<void> {
  await page.goto(`/gerente?${query}`);
  await page.getByRole('button', { name: `Probar como ${who}` }).click();
  await openPlace(page, 'Reportes');
  await expect(page.getByRole('tab', { name: 'Ventas' })).toHaveAttribute('aria-selected', 'true');
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00-06:00`));
});
// a request still on its way when a test ends must not fail it
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('C1: each way of "Ventas por" says the rows and the total of the API', async ({ page }) => {
  const seen = await serve(page);
  await open(page);
  // 4 × $250.50 + 3 × $300 − $85 given back = $1,817 in 7 bills: $259.57
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  await expect(figure(page, 'tickets')).toHaveText('7');
  await expect(figure(page, 'average')).toHaveText('$260');
  await expect(rows(page)).toHaveText(['Lun 284$1,002', 'Mar 290$0', 'Hoy3$815']);
  await expect(total(page)).toHaveText('Total7$1,817');

  await by(page, 'Hora').click();
  await expect(rows(page)).toHaveText(['2 p. m.2$465.50', '9 p. m.5$1,351.50']);
  await expect(total(page)).toHaveText('Total7$1,817');
  await by(page, 'Mesero').click();
  await expect(rows(page)).toHaveText(['Ana6$1,717', 'Beto1$100']);
  await expect(total(page)).toHaveText('Total7$1,817');
  await by(page, 'Platillo').click();
  await expect(rows(page)).toHaveText([
    'Tacos al pastor (orden de 3)12$1,727',
    'Barbacoa0.75 kg$90',
  ]);
  await expect(total(page)).toHaveText('Total$1,817');
  // the choice is in the address
  expect(new URL(page.url()).searchParams.get('por')).toBe('platillo');
  expect(seen.refused).toEqual([]);
});

test('a bill closed meanwhile: the figures, the charts and the table are of the same moment', async ({
  page,
}) => {
  let bills = 3;
  const seen = await serve(page, (date) =>
    date === TODAY ? { bills, each: 30_000 } : known(date),
  );
  await open(page, 'comparar=anterior');
  await expect(figure(page, 'sales')).toHaveText('$1,902');
  await expect(before(page, 'sales')).toHaveText('Antes $1,200 +$702');
  for (const [name, sales, count] of [
    ['Mesero', '$2,202', '8'],
    ['Platillo', '$2,502', '9'],
    ['Hora', '$2,802', '10'],
    ['Forma de pago', '$3,102', '11'],
  ] as const) {
    bills += 1;
    // the new figures wait: the old ones stay on screen, and no table contradicts them
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let held = 0;
    const hold = async (route: Route) => {
      const q = new URL(route.request().url()).searchParams;
      if (q.get('group_by') === 'day') {
        held += 1;
        await gate;
      }
      await route.fallback();
    };
    await page.route(SALES, hold);
    const old = (await figure(page, 'sales').textContent()) ?? '';
    await by(page, name).click();
    await expect.poll(() => held).toBeGreaterThan(0);
    await expect(figure(page, 'sales')).toHaveText(old);
    await expect(table(page)).toHaveCount(0);
    release();
    await expect(total(page)).toContainText(sales);
    await expect(figure(page, 'sales')).toHaveText(sales);
    await expect(figure(page, 'tickets')).toHaveText(count);
    await expect(chart(page, 'Cuentas por día').getByRole('img')).toHaveAccessibleName(
      new RegExp(`Hoy: ${String(bills)}, antes`),
    );
    await expect(before(page, 'sales')).toHaveText(/^Antes \$1,200 \+/);
    await page.unroute(SALES, hold);
  }
  await by(page, 'Día').click();
  await expect(total(page)).toHaveText('Total11$3,102');
  // nothing closed since: the figures are not read again
  await page.waitForLoadState('networkidle');
  seen.asked.length = 0;
  await by(page, 'Mesero').click();
  await expect(total(page)).toContainText('$3,102');
  expect(different(seen.asked)).toBe(1);
});

test('bills that never stop closing end in "Intentar de nuevo", not in a loop nor in two totals', async ({
  page,
}) => {
  let bills = 3;
  let busy = false;
  const seen = await serve(page, (date) => {
    if (date === TODAY && busy) bills += 1;
    return date === TODAY ? { bills, each: 30_000 } : known(date);
  });
  await open(page);
  await expect(figure(page, 'sales')).toHaveText('$1,902');
  busy = true;
  await by(page, 'Mesero').click();
  await expect(page.getByRole('alert')).toHaveText('No pudimos cargar las ventas.');
  await expect(figure(page, 'sales')).toHaveText(/^\$\d/);
  await expect(table(page)).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  const asked = seen.asked.length;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
  expect(seen.asked).toHaveLength(asked);
  busy = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(table(page)).toBeVisible();
  await expect(total(page)).toContainText(await figure(page, 'sales').innerText());
});

for (const name of ['Mesero', 'Hora', 'Platillo', 'Forma de pago'])
  test(`TM-2237: away and back while a bill closes, "${name}" follows the newer figures`, async ({
    page,
  }) => {
    let bills = 3;
    let busy = false;
    const seen = await serve(page, (date) => {
      if (date === TODAY && busy) bills += 1;
      return date === TODAY ? { bills, each: 30_000 } : known(date);
    });
    await open(page);
    await by(page, name).click();
    await expect(total(page)).toContainText('$1,902');
    /** To last week and back before it loads: the table answers, and then the figures do. */
    const awayAndBack = async (meanwhile: () => void) => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      // the figures ask by day, the table its own grouping
      const hold = async (route: Route) => {
        const q = new URL(route.request().url()).searchParams;
        if (q.get('group_by') === 'day') await gate;
        await route.fallback();
      };
      await page.route(SALES, hold);
      await pickPeriod(page, 'Semana pasada');
      await expect(page.locator('[data-figure]')).toHaveCount(0);
      await pickPeriod(page, 'Esta semana');
      await expect(total(page)).toContainText(await figure(page, 'sales').innerText());
      meanwhile();
      release();
      await page.unroute(SALES, hold);
    };
    await awayAndBack(() => {
      bills += 1;
    });
    await expect(figure(page, 'sales')).toHaveText('$2,202');
    await expect(figure(page, 'tickets')).toHaveText('8');
    await expect(total(page)).toContainText('$2,202');
    // bills that never stop closing: it gives up, with no second total and no loop
    await page.waitForLoadState('networkidle');
    await awayAndBack(() => {
      busy = true;
    });
    await expect(page.getByRole('alert')).toHaveText('No pudimos cargar las ventas.');
    await expect(table(page)).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    const asked = seen.asked.length;
    await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
    expect(seen.asked).toHaveLength(asked);
    busy = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(table(page)).toBeVisible();
    await expect(total(page)).toContainText(await figure(page, 'sales').innerText());
  });

test('the keyboard goes over the points of a chart', async ({ page }) => {
  await serve(page);
  await open(page);
  const bills = chart(page, 'Cuentas por día');
  await expect(bills.locator('.board-lines b')).toHaveText('4'); // the best one
  await bills.getByRole('img').focus();
  await page.keyboard.press('ArrowLeft'); // from the end: the last one
  await expect(bills.locator('.board-lines b')).toHaveText('3');
  await page.keyboard.press('ArrowLeft');
  await expect(bills.locator('.board-lines b')).toHaveText('0');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(bills.locator('.board-lines b')).toHaveText('3');
  await page.keyboard.press('Tab');
  await expect(bills.locator('.board-lines b')).toHaveText('4');
});

test('C2: a day with no bills has "—" for average ticket, in the figure and in the chart', async ({
  page,
}) => {
  await serve(page);
  await open(page);
  const average = chart(page, 'Ticket promedio por día');
  await expect(average.getByRole('img')).toHaveAccessibleName('Lun 28: $251; Mar 29: —; Hoy: $272');
  // Tuesday cuts the line: a point has no zero there
  await expect(average.locator('.board-lines i')).toHaveCount(2);
  await average.locator('.board-days > *').nth(1).hover();
  await expect(average.locator('.board-lines b')).toHaveText('—');
  await expect(chart(page, 'Cuentas por día').getByRole('img')).toHaveAccessibleName(
    'Lun 28: 4; Mar 29: 0; Hoy: 3',
  );
  await page.getByLabel('Desde', { exact: true }).fill('2026-12-29');
  await page.getByLabel('Hasta', { exact: true }).fill('2026-12-29');
  await expect(figure(page, 'average')).toHaveText('—');
  await expect(figure(page, 'sales')).toHaveText('$0');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await by(page, 'Hora').click();
  await expect(limit(page)).toHaveText('Sin ventas en estas fechas');
});

test('C3: a grouping other than by day says its 7 days, and asks for nothing it refuses', async ({
  page,
}) => {
  const seen = await serve(page);
  await open(page, 'periodo=mes');
  await expect(rows(page)).toHaveCount(5); // weeks
  await expect(rows(page).first()).toContainText('1–6 dic');
  await expect(chart(page, 'Cuentas por semana')).toBeVisible();
  for (const [name, words] of [
    ['Hora', 'Por hora se pueden ver hasta 7 días'],
    ['Platillo', 'Por platillo se pueden ver hasta 7 días'],
    ['Forma de pago', 'Por forma de pago se pueden ver hasta 7 días'],
    ['Mesero', 'Por mesero se pueden ver hasta 7 días'],
  ] as const) {
    const asked = seen.asked.length;
    await by(page, name).click();
    await expect(limit(page)).toHaveText(words);
    await expect(figure(page, 'sales')).toHaveText(/^\$\d/);
    expect(seen.asked).toHaveLength(asked);
  }
  // the same choice answers as soon as the dates allow it
  await pickPeriod(page, 'Semana pasada');
  await expect(rows(page).first()).toContainText('Ana');
  expect(seen.refused).toEqual([]);
});

test('TM-2238: "Este año" is by month, asked once, with the months with nothing at $0', async ({
  page,
}) => {
  // January and February sold nothing
  const seen = await serve(page, (date) =>
    date < '2026-03-01' && date > '2025-12-31' ? { bills: 0, each: 0 } : known(date),
  );
  await open(page, 'periodo=anio');
  await expect(rows(page)).toHaveCount(12);
  await expect(rows(page).nth(0)).toHaveText('Ene0$0');
  await expect(rows(page).nth(1)).toHaveText('Feb0$0');
  await expect(rows(page).nth(2)).toContainText('Mar62$9,300');
  await expect(limit(page)).toHaveCount(0);
  await expect(total(page)).toContainText(await figure(page, 'sales').innerText());
  await expect(chart(page, 'Cuentas por mes').getByRole('img')).toHaveAccessibleName(
    /^Ene: 0; Feb: 0; Mar: 62; /,
  );
  await expect(chart(page, 'Ticket promedio por mes').getByRole('img')).toHaveAccessibleName(
    /^Ene: —; Feb: —; Mar: \$150; /,
  );
  expect(different(seen.asked)).toBe(1);
  await compareOn(page).click();
  await expect(before(page, 'tickets')).toHaveText(/^Antes \d/);
  expect(different(seen.asked)).toBe(2);
  expect(seen.asked.map((u) => u.searchParams.get('group_by'))).not.toContain('hour');
  for (const [name, words] of [
    ['Hora', 'Por hora se pueden ver hasta 7 días'],
    ['Mesero', 'Por mesero se pueden ver hasta 7 días'],
  ] as const) {
    await by(page, name).click();
    await expect(limit(page)).toHaveText(words);
  }
  expect(seen.refused).toEqual([]);
});

test('TM-2238: more than 366 chosen days say the limit, and ask for nothing', async ({ page }) => {
  const seen = await serve(page);
  await open(page);
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  await page.getByLabel('Desde', { exact: true }).fill('2025-01-01');
  await expect(page.getByText('Elige 366 días como máximo')).toBeVisible();
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  await expect(page.getByText('No pudimos cargar las ventas.')).toHaveCount(0);
  expect(seen.refused).toEqual([]);
});

test('TM-2238: a year the server takes too long to add up offers to try again', async ({
  page,
}) => {
  await serve(page);
  let slow = true;
  await page.route(SALES, async (route) => {
    if (!slow) return route.fallback();
    await route.fulfill({
      status: 503,
      json: { error: { code: 'internal', message: 'x', message_es: 'Intenta de nuevo' } },
    });
  });
  await open(page, 'periodo=anio');
  await expect(page.getByRole('alert')).toHaveText('Intenta de nuevo');
  slow = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(rows(page)).toHaveCount(12);
});

test('C4: a manager sees the sales and no profit, and nothing of finance is asked for', async ({
  page,
}) => {
  await serve(page);
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/v1/')) asked.push(new URL(r.url()).pathname);
  });
  await open(page, 'comparar=anterior', 'gerente');
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  await expect(before(page, 'sales')).toHaveText(/^Antes \$/);
  for (const name of ['Hora', 'Platillo', 'Mesero', 'Forma de pago']) {
    await by(page, name).click();
    await expect(total(page)).toContainText('$1,817');
  }
  await page.getByRole('tab', { name: 'Cortes' }).click();
  await expect(page.getByRole('status', { name: 'Cargando' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/utilidad|ganancia|margen|costo/i);
  expect(asked).toContain('/v1/reports/sales');
  expect(asked.filter((p) => /finance|dashboard|losses|dishes|recipes/.test(p))).toEqual([]);
});

test('C5: comparing is of the figures and the charts, whatever "Ventas por" says', async ({
  page,
}) => {
  const seen = await serve(page);
  await open(page);
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  // nothing of the other period is asked for until it is
  expect(startsOf(seen.asked).filter((d) => d < '2026-12-28')).toEqual([]);
  await expect(page.locator('.board-before')).toHaveCount(0);
  await expect(page.getByTestId('before-line')).toHaveCount(0);
  await compareOn(page).click();
  // 2 × $400 + $200 + 2 × $100 = $1,200 in 5 bills: $240
  await expect(before(page, 'sales')).toHaveText('Antes $1,200 +$617');
  await expect(before(page, 'tickets')).toHaveText('Antes 5 +2');
  await expect(before(page, 'average')).toHaveText('Antes $240 +$20');
  for (const name of ['Día', 'Hora', 'Platillo', 'Mesero', 'Forma de pago']) {
    await by(page, name).click();
    await expect(rows(page).first()).toBeVisible();
    await expect(before(page, 'sales')).toHaveText('Antes $1,200 +$617');
    await expect(page.getByTestId('before-line')).toHaveCount(2);
    await expect(table(page)).not.toContainText(/antes \$|\+|contra/i);
    await expect(table(page).locator('thead th')).toHaveCount(name === 'Forma de pago' ? 4 : 3);
  }
  await expect(chart(page, 'Cuentas por día').getByRole('img')).toHaveAccessibleName(
    'Lun 28: 4, antes 21 dic: 2; Mar 29: 0, antes 22 dic: 1; Hoy: 3, antes 23 dic: 2',
  );
  await page.getByRole('button', { name: 'Quitar comparación' }).click();
  await expect(page.locator('.board-before')).toHaveCount(0);
  await expect(page.getByTestId('before-line')).toHaveCount(0);
});

test('periods of different days go per day, but not the average ticket', async ({ page }) => {
  await serve(page);
  await open(
    page,
    'periodo=fechas&desde=2026-12-28&hasta=2026-12-30&comparar=otras&contra=2026-12-01&contrahasta=2026-12-10',
  );
  await expect(note(page)).toHaveText('3 contra 10 días');
  // $1,817 / 3 − $3,000 / 10 = 605.67 − 300; 7 / 3 − 20 / 10 = 0.3 bills
  await expect(before(page, 'sales')).toHaveText('Antes $3,000 +$306 por día');
  await expect(before(page, 'tickets')).toHaveText('Antes 20 +0.3 por día');
  await expect(before(page, 'average')).toHaveText('Antes $150 +$110');
  await page.getByLabel('Comparar hasta').fill('2026-12-02');
  await expect(note(page)).toHaveText('3 contra 2 días');
  // 7 / 3 − 4 / 2 = 0.3
  await expect(before(page, 'tickets')).toHaveText('Antes 4 +0.3 por día');
  await page.getByLabel('Hasta', { exact: true }).fill('2026-12-28');
  await page.getByLabel('Desde', { exact: true }).fill('2026-12-25');
  // 3 × 2 + 4 = 10 bills in 4 days against 2 a day
  await expect(before(page, 'tickets')).toHaveText('Antes 4 +0.5 por día');
  await page.getByLabel('Hasta', { exact: true }).fill('2026-12-27');
  await expect(before(page, 'sales')).toHaveText('Antes $600 Igual por día');
  await expect(before(page, 'tickets')).toHaveText('Antes 4 Igual por día');
  await expect(before(page, 'average')).toHaveText('Antes $150 Igual');
  await page.goto(
    '/gerente?periodo=fechas&desde=2026-12-28&hasta=2026-12-30&comparar=otras&contra=2026-12-01&contrahasta=2026-12-10',
  );
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await openPlace(page, 'Reportes');
  // the line has the three days in its place, and says which
  await expect(chart(page, 'Cuentas por día').locator('.is-before').first()).toHaveText(
    '1 – 3 dic 2026',
  );
});

test('a period with no bills says "Sin datos", with no difference', async ({ page }) => {
  await serve(page, (date) => (date < '2026-12-28' ? { bills: 0, each: 0 } : known(date)));
  await open(page, 'comparar=anterior');
  await expect(note(page)).toHaveText('Sin datos: 21 – 23 dic 2026');
  await expect(page.locator('.board-before')).toHaveText(Array<string>(3).fill('Sin datos'));
  await expect(page.getByTestId('before-line')).toHaveCount(0);
});

test('TM-2237: the same refund comes off the card and the dish without a second total', async ({
  page,
}) => {
  const seen = await serve(page);
  await open(page, 'por=pago');
  await expect(table(page).locator('thead th')).toHaveText([
    'Forma de pago',
    'Cuentas',
    'Ventas',
    'Propina',
  ]);
  // One mixed bill. Its cash payment was $180 plus $20 tip, tendered $500.
  await expect(rows(page)).toHaveText(['Efectivo1$180$20', 'Tarjeta7$1,637$0']);
  await expect(total(page)).toHaveText('Total7$1,817$20');
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  await page.waitForLoadState('networkidle');
  seen.asked.length = 0;
  await by(page, 'Platillo').click();
  await expect(table(page).locator('tfoot tr')).toHaveText(['Total$1,817']);
  expect(different(seen.asked)).toBe(1);
  for (const name of ['Hora', 'Mesero']) {
    await by(page, name).click();
    await expect(total(page)).toHaveText('Total7$1,817');
  }
});

test('TM-2237: a card refund without a new sale shows up on its own day', async ({ page }) => {
  const yesterday = '2026-12-29';
  await page.route(SALES, async (route) => {
    const q = new URL(route.request().url()).searchParams;
    const group = q.get('group_by') ?? '';
    const date = q.get('start') ?? '';
    const old = date === yesterday;
    const amounts = {
      net_sales: old ? 8500 : 0,
      dish_refunds: old ? 0 : 8500,
      tickets: old ? 1 : 0,
      tips: 0,
    };
    const data =
      group === 'payment_method'
        ? { key: 'card', label: 'Tarjeta' }
        : group === 'item'
          ? { key: 'g', label: 'Gringa', units: old ? '1' : '0' }
          : group === 'staff'
            ? { key: 'a', label: 'Ana' }
            : { key: group === 'day' ? date : `${date}T14:00`, label: '14:00' };
    await route.fulfill({
      json: {
        location_id: null,
        start: date,
        end: date,
        group_by: group,
        rows: [row({ ...amounts, ...data })],
        total: row(amounts),
      },
    });
  });
  await open(page, 'periodo=fechas&desde=2026-12-29&hasta=2026-12-29&por=pago');
  await expect(rows(page)).toHaveText(['Tarjeta1$85$0']);
  await pickPeriod(page, 'Hoy');
  await expect(rows(page)).toHaveText(['Tarjeta0−$85$0']);
  for (const name of ['Platillo', 'Hora', 'Mesero']) {
    await by(page, name).click();
    await expect(total(page)).toContainText('−$85');
    await expect(figure(page, 'sales')).toHaveText('−$85');
    if (name === 'Platillo') await expect(rows(page)).toHaveText(['Gringa0−$85']);
  }
});

test('TM-2237: beside the side menu no amount of the payment table is cut', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let sales = 0;
  await page.route(SALES, async (route) => {
    const q = new URL(route.request().url()).searchParams;
    const [start, group] = [q.get('start') ?? '', q.get('group_by')];
    const amounts = {
      net_sales: sales,
      tips: Math.round(sales / 10),
      tickets: 45,
      dish_refunds: 0,
    };
    const none = { tips: 0, tickets: 1, dish_refunds: 0 };
    const of =
      group === 'payment_method'
        ? [
            row({ ...amounts, key: 'cash', label: 'Efectivo' }),
            row({ ...none, key: 'transfer', label: 'Transferencia' }),
          ]
        : [row({ ...amounts, key: group === 'day' ? start : `${start}T14:00`, label: '14:00' })];
    await route.fulfill({
      json: {
        location_id: null,
        start,
        end: q.get('end'),
        group_by: group,
        rows: of,
        total: row(amounts),
      },
    });
  });
  for (sales of [35_845_050, 123_456_750, 1_234_567_850]) {
    await page.setViewportSize({ width: 1180, height: 820 });
    await open(page, 'periodo=fechas&desde=2026-12-30&hasta=2026-12-30&por=pago');
    await expect(rows(page)).toHaveCount(2);
    for (const width of [559, 560, 599, 600, 610, 620, 630, 640, 660, 680, 700, 719, 720, 768]) {
      await page.setViewportSize({ width, height: 820 });
      const cut = await page.locator('.sales-by').evaluate((card) => {
        const edge = card.getBoundingClientRect().right;
        return Array.from(card.querySelectorAll('.sales-table .num'))
          .filter((cell) => {
            const text = document.createRange();
            text.selectNodeContents(cell);
            return text.getBoundingClientRect().right > edge;
          })
          .map((cell) => cell.textContent);
      });
      expect(cut, `${String(sales)} at ${String(width)} px`).toEqual([]);
    }
  }
});

test('a slow answer of an old choice never lands on the new one', async ({ page }) => {
  await serve(page);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const late: Promise<unknown>[] = [];
  await page.route(SALES, async (route) => {
    const start = new URL(route.request().url()).searchParams.get('start') ?? '';
    // this week and its table wait; the week before answers at once
    if (start >= '2026-12-28') {
      late.push(route.request().response());
      await gate;
    }
    await route.fallback();
  });
  await open(page, 'por=mesero');
  await expect.poll(() => late.length).toBeGreaterThan(1);
  await expect(page.locator('[data-figure]')).toHaveCount(0);
  await pickPeriod(page, 'Semana pasada');
  // 5 bills of three days, and four days of 2 × $150
  await expect(figure(page, 'sales')).toHaveText('$2,400');
  await expect(total(page)).toHaveText('Total13$2,400');
  release();
  await Promise.all(late);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  await expect(figure(page, 'sales')).toHaveText('$2,400');
  await expect(total(page)).toHaveText('Total13$2,400');
});

test('what fails says so and can be asked for again, with the rest in place', async ({ page }) => {
  await serve(page);
  let failing = (url: URL) => url.searchParams.get('group_by') === 'staff';
  await page.route(SALES, (route) =>
    failing(new URL(route.request().url()))
      ? route.fulfill({
          status: 500,
          json: { error: { code: 'internal', message: 'x', message_es: 'Algo falló' } },
        })
      : route.fallback(),
  );
  await open(page, 'por=mesero');
  await expect(page.getByRole('alert')).toHaveText('Algo falló');
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  failing = (url) => (url.searchParams.get('start') ?? '') < '2026-12-28';
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(total(page)).toContainText('$1,817');
  await compareOn(page).click();
  await expect(page.getByRole('alert')).toHaveText('Algo falló');
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  await expect(page.locator('.board-before')).toHaveCount(0);
  failing = () => false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(before(page, 'sales')).toHaveText(/^Antes \$/);
});

test('the dates are of both sections and of Finanzas, and the address keeps them', async ({
  page,
}) => {
  await serve(page);
  const shifts: URL[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/v1/shifts?')) shifts.push(new URL(r.url()));
  });
  await open(page);
  await pickPeriod(page, 'Semana pasada');
  await page.getByRole('tab', { name: 'Cortes' }).click();
  await animationsEnded(page);
  await expect(periodSelect(page)).toHaveValue('last-week');
  await expect(compareOn(page)).toHaveCount(0);
  await expect.poll(() => shifts.at(-1)?.searchParams.get('start')).toBe('2026-12-21');
  expect(shifts.at(-1)?.searchParams.get('end')).toBe('2026-12-27');
  await openPlace(page, 'Finanzas');
  await expect(periodSelect(page)).toHaveValue('last-week');
  await openPlace(page, 'Reportes');
  await by(page, 'Mesero').click();
  await page.reload();
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await openPlace(page, 'Reportes');
  await expect(periodSelect(page)).toHaveValue('last-week');
  await expect(by(page, 'Mesero')).toHaveAttribute('aria-pressed', 'true');
});

test('with two branches, the reports are of the one picked: there is no "todas"', async ({
  page,
}) => {
  const seen = await serve(page);
  const [centro, norte] = ['c1', 'c2'].map((n) => `00000000-0000-0000-0000-0000000000${n}`);
  await page.route('**/v1/me', async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as object;
    const locations = [
      { id: centro, name: 'Centro' },
      { id: norte, name: 'Norte' },
    ];
    await route.fulfill({ response, json: { ...me, all_locations: false, locations } });
  });
  await open(page);
  await expect(figure(page, 'sales')).toHaveText('$1,817');
  const places = () => [...new Set(seen.asked.map((u) => u.searchParams.get('location_id')))];
  expect(places()).toEqual([centro]);
  const picker = page.locator('main').getByLabel('Sucursal');
  await expect(picker.locator('option')).toHaveText(['Centro', 'Norte']);
  seen.asked.length = 0;
  await picker.selectOption({ label: 'Norte' });
  await expect.poll(places).toEqual([norte]);
  expect(new URL(page.url()).searchParams.get('sucursal')).toBe(norte);
});

test('nothing moves with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await serve(page);
  await open(page, 'comparar=anterior');
  await expect(page.getByTestId('before-line').first()).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.board-lines').first()).toHaveCSS('animation-name', 'none');
});

for (const [name, size] of [
  ['small-phone', { width: 320, height: 640 }],
  ['android', { width: 360, height: 740 }],
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport: size });
    test('everything fits in its card, in millions too, and passes axe', async ({ page }) => {
      await serve(page, (date) => {
        const { bills, each, refund = 0 } = known(date);
        return { bills: bills * 1000, each: each * 3, refund: refund * 1000 };
      });
      await open(
        page,
        'periodo=fechas&desde=2026-12-14&hasta=2026-12-27&comparar=otras&contra=2026-12-01&contrahasta=2026-12-10',
      );
      await expect(before(page, 'sales')).toContainText('por día');
      const fits = async () => {
        await animationsEnded(page);
        expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
        expect(await outsideOf(page, '.board-block, .board-chart, .sales-by, .date-row')).toEqual(
          [],
        );
        expect(await cutFields(page)).toEqual([]);
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      };
      await fits();
      await pickPeriod(page, 'Esta semana');
      for (const group of ['Hora', 'Platillo', 'Mesero', 'Forma de pago']) {
        await by(page, group).click();
        await expect(rows(page).first()).toBeVisible();
        await fits();
      }
    });

    test('payment headers, amounts and bars align without clipping', async ({ page }) => {
      const labels = ['Efectivo', 'Tarjeta', 'Transferencia', 'Pago con QR', 'Sin cobro'];
      const amounts = { net_sales: 123_456_750, tips: 1_234_550, dish_refunds: 0 };
      await page.route(SALES, async (route) => {
        const q = new URL(route.request().url()).searchParams;
        const group = q.get('group_by');
        const date = q.get('start') ?? '';
        const methods = labels.map((label, i) =>
          row({
            key: ['cash', 'card', 'transfer', 'qr', 'unpaid'][i],
            label,
            tickets: 1,
            net_sales: i ? 100 : amounts.net_sales - 400,
            tips: i ? 0 : amounts.tips,
            dish_refunds: 0,
          }),
        );
        const summary = row({ ...amounts, tickets: 5 });
        await route.fulfill({
          json: {
            location_id: null,
            start: date,
            end: date,
            group_by: group,
            total: summary,
            rows:
              group === 'payment_method'
                ? methods
                : [{ ...summary, key: group === 'day' ? date : date + 'T14:00', label: '14:00' }],
          },
        });
      });
      await open(page, 'periodo=fechas&desde=2026-12-29&hasta=2026-12-29&por=pago');
      await expect(total(page)).toHaveText('Total5$1,234,567.50$12,345.50');
      await expect(table(page).locator('tbody .grow-bar')).toHaveCount(labels.length);
      await animationsEnded(page);
      const layout = await table(page).evaluate(async (el) => {
        await document.fonts.ready;
        const edges = (cell: Element) => {
          const { left, right } = cell.getBoundingClientRect();
          return [left, right];
        };
        const headers = Array.from(el.querySelectorAll('thead th'), (th) => {
          const range = document.createRange();
          range.selectNodeContents(th);
          return range.getClientRects().length;
        });
        const columns = Array.from(el.querySelectorAll('tr'), (tr) =>
          Array.from(tr.querySelectorAll('.num'), edges),
        );
        const bars = Array.from(el.querySelectorAll('tbody .grow-bar'), edges);
        const clipped = Array.from(el.querySelectorAll('th, td, .sales-name span'))
          .filter(
            (cell) => cell.scrollWidth > cell.clientWidth || cell.scrollHeight > cell.clientHeight,
          )
          .map((cell) => cell.textContent);
        return { headers, columns, bars, clipped };
      });
      expect(layout.headers).toEqual([1, 1, 1, 1]);
      for (const cols of layout.columns) expect(cols).toEqual(layout.columns[0]);
      for (const bar of layout.bars) expect(bar).toEqual(layout.bars[0]);
      expect(layout.clipped).toEqual([]);
      expect(await outsideOf(page, '.sales-by')).toEqual([]);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
    });

    test('pictures', async ({ page }) => {
      await serve(page, (date) => {
        const n = Number(date.slice(8)) + Number(date.slice(5, 7));
        return { bills: 60 + ((n * 17) % 45), each: 21_000 + ((n * 731) % 9_000), refund: 8_500 };
      });
      await open(page, 'periodo=semana-pasada');
      const shot = async (what: string) => {
        await animationsEnded(page);
        expect(await cutFields(page)).toEqual([]);
        if (SHOTS !== undefined)
          await page.screenshot({ path: `${SHOTS}/2062-${what}-${name}.png`, fullPage: true });
      };
      await expect(rows(page)).toHaveCount(7);
      await shot('ventas');
      await compareOn(page).click();
      await expect(before(page, 'sales')).toHaveText(/\$/);
      await by(page, 'Platillo').click();
      await expect(rows(page).first()).toBeVisible();
      await shot('comparar');
      await by(page, 'Forma de pago').click();
      await expect(table(page).getByText('Tarjeta')).toBeVisible();
      await shot('forma-de-pago');
      await pickPeriod(page, 'Este mes');
      await by(page, 'Hora').click();
      await expect(limit(page)).toBeVisible();
      await shot('limite');
    });
  });
}

test('signs in as the manager on this page', async ({ page }) => {
  await serve(page);
  await signInDemo(page, 'gerente');
  await expect(figure(page, 'sales')).toHaveText('$1,817');
});
