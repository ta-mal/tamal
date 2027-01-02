import { readFileSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import type { Locator } from '@playwright/test';
import type { CashMovement, ShiftReport } from '@tamal/api-client';
import { expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { periodSelect, pickPeriod } from './finance-helpers';
import { animationsEnded, navigation, openPlace, signInDemo } from './shell-helpers';

/**
 * Reportes › Cortes in the back office (#2063), by the dates of the row (#2062). The first test closes a real drawer on a
 * tablet and reads it from the office, both against the mock; the rest answer the list and the
 * reports with the server's own (`vectors/shift_report.json`), one per odd case. Screenshots go
 * where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
const OWNER = { authorization: 'Bearer mock-owner' };

const { cases } = JSON.parse(
  readFileSync(
    new URL('../../../packages/api-contracts/vectors/shift_report.json', import.meta.url),
    'utf8',
  ),
) as { cases: { name: string; expected: ShiftReport }[] };
const reportOf = (name: string): ShiftReport => {
  const at = cases.findIndex((c) => c.name === name);
  const found = cases[at]?.expected;
  if (found === undefined) throw new Error(name);
  // the cases share one shift id: in a list each needs its own
  const id = `00000000-0000-0000-0000-${String(at).padStart(12, '0')}`;
  return { ...found, shift: { ...found.shift, id } };
};

const rows = (page: Page) =>
  page.getByRole('table', { name: 'Cortes de caja' }).locator('tbody tr');
const panel = (page: Page) => page.getByRole('dialog', { name: /^Corte, / });

async function openCortes(page: Page): Promise<void> {
  await openPlace(page, 'Reportes');
  await page.getByRole('tab', { name: 'Cortes' }).click();
  await animationsEnded(page);
}

/** Answers the list and the reports; an open shift is answered too when the app asks for it. */
async function serve(page: Page, reports: ShiftReport[]): Promise<URL[]> {
  const asked: URL[] = [];
  await page.route(/\/v1\/shifts(\/|\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    asked.push(url);
    const id = /\/v1\/shifts\/([^/]+)$/.exec(url.pathname)?.[1];
    const status = url.searchParams.get('status');
    await route.fulfill({
      json:
        id === undefined
          ? {
              items: reports
                .map((r) => r.shift)
                .filter((s) => status === null || s.status === status),
              next_cursor: null,
            }
          : reports.find((r) => r.shift.id === id),
    });
  });
  return asked;
}

const centavos = (text: string) => Math.round(Number(text.replace(/[^\d.-]/g, '')) * 100);
/** The amounts of the account's lines, without "Debía haber" and "Se contó". */
async function linesOf(corte: Locator): Promise<number[]> {
  const account = corte.locator('.corte-account').first();
  return (await account.locator('div:not(.is-total) > dd').allTextContents()).map(centavos);
}
const sum = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);

test('a drawer closed short on a tablet reads in the office with its whole account (C1, C3)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  // a float of its own, so its row is told from the other tests' on the shared mock
  const cents = String(Math.floor(Math.random() * 90) + 10);
  const pesos = Math.floor(Math.random() * 900) + 1000;
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill(`${String(pesos)}.${cents}`);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await page.getByRole('button', { name: 'Salida de efectivo' }).click();
  const move = page.getByRole('dialog', { name: 'Salida de efectivo' });
  await move.getByLabel('Monto').fill('450');
  await move.getByLabel('Motivo').selectOption({ label: 'Pago a proveedor' });
  await move.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByTestId('cash-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  await count.getByLabel('Cuántos $100.00').fill('1');
  const pushed = page.waitForResponse(
    (r) =>
      r.url().includes('/v1/pos/sync/push') &&
      (r.request().postData() ?? '').includes('counted_cash'),
  );
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  // #1998: an assertion, not a read, so the "Diferencia en el cajón" handler passes that step first
  await expect(page.getByTestId('result-expected')).toBeVisible();
  const expected = await page.getByTestId('result-expected').innerText();
  const difference = await page.getByTestId('result-difference').innerText();
  expect((await pushed).ok()).toBe(true);

  const { items } = (await (
    await page.request.get('/v1/shifts?status=closed&limit=200', { headers: OWNER })
  ).json()) as { items: ShiftReport['shift'][] };
  const mine = items.find((s) => s.opening_float === pesos * 100 + Number(cents));
  if (mine === undefined) throw new Error('the shift did not reach the mock');
  await page.clock.setFixedTime(new Date(`${mine.business_date}T18:00:00-06:00`));

  await signInDemo(page, 'dueño');
  await openCortes(page);
  const result = difference.replace('Falta', 'Faltó');
  const row = rows(page).filter({ hasText: result });
  await expect(row).toContainText('Beto');
  await row.getByRole('button').click();
  const corte = panel(page);
  await expect(corte).toContainText(result);
  await expect(corte).toContainText('Salida · Pago a proveedor');
  await expect(corte.getByTestId('corte-expected')).toContainText(expected);
  await expect(corte.getByTestId('corte-counted')).toContainText('$100.00');
  expect(sum(await linesOf(corte))).toBe(centavos(expected));
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`cortes at ${name}`, () => {
    test.use({ viewport: size });

    test('ins, outs, withdrawals and corrections, all in the account (C3), and axe', async ({
      page,
    }) => {
      const report = reportOf('closed_day');
      await serve(page, [
        report,
        reportOf('recount_that_stands'),
        reportOf('hand_ins_written_off'),
      ]);
      await signInDemo(page, 'dueño');
      await openCortes(page);
      await expect(rows(page)).toHaveCount(3);
      await animationsEnded(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/cortes-lista-${name}.png` });

      await rows(page).filter({ hasText: 'Sobró $9.00' }).getByRole('button').click();
      const corte = panel(page);
      await expect(corte.getByTestId('corte-expected')).toContainText('$1,191.00');
      expect(sum(await linesOf(corte))).toBe(report.expected_cash);
      const words: Partial<Record<CashMovement['kind'], string>> = {
        cash_in: 'Entrada',
        cash_out: 'Salida',
        withdrawal: 'Retiro',
        correction: 'Corrección',
      };
      for (const m of report.cash_movements)
        await expect(corte.locator('dt', { hasText: words[m.kind] ?? m.kind })).toHaveCount(1);
      await animationsEnded(page);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/corte-${name}.png` });
      // the corte the tablet prints, whole
      await corte.getByText('Corte completo').click();
      await expect(corte.locator('pre')).toContainText('Efectivo esperado');
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(corte).toBeHidden();
    });
  });
}

test('short is said in words and in the alarm colour; an exact one is not (C1, C2)', async ({
  page,
}) => {
  await serve(page, [reportOf('recount_that_stands'), reportOf('hand_ins_written_off')]);
  await signInDemo(page, 'dueño');
  await openCortes(page);
  const colour = (word: string) =>
    rows(page)
      .locator('b', { hasText: word })
      .evaluate((e) => getComputedStyle(e).color);
  await expect(rows(page).filter({ hasText: 'Faltó $95.00' })).toHaveCount(1);
  await expect(rows(page).locator('b', { hasText: /^Cuadra$/ })).toHaveCount(1);
  const plain = await rows(page)
    .first()
    .locator('td')
    .first()
    .evaluate((e) => getComputedStyle(e).color);
  expect(await colour('Cuadra')).toBe(plain);
  expect(await colour('Faltó')).not.toBe(plain);
});

test('a shift still open is not listed nor asked for (C4)', async ({ page }) => {
  const open = cases.find((c) => c.expected.shift.status === 'open')?.expected;
  if (open === undefined) throw new Error('no open case');
  const closed = reportOf('closed_day');
  const other = { ...open, shift: { ...open.shift, id: '00000000-0000-0000-0000-0000000000f1' } };
  const asked = await serve(page, [other, closed]);
  await signInDemo(page, 'dueño');
  await openCortes(page);
  await expect(rows(page)).toHaveCount(1);
  expect(asked.some((u) => u.pathname.endsWith(other.shift.id))).toBe(false);
});

/** The account's own branches, as `GET /v1/me` says them. */
async function branches(page: Page, count: 1 | 2): Promise<string[]> {
  const all = [
    { id: '00000000-0000-0000-0000-0000000000c1', name: 'Centro' },
    { id: '00000000-0000-0000-0000-0000000000c2', name: 'Norte' },
  ].slice(0, count);
  await page.route('**/v1/me', async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as object;
    await route.fulfill({ response, json: { ...me, all_locations: false, locations: all } });
  });
  await page.route(/\/v1\/locations\/[^/]+$/, async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    await route.fulfill({
      json: { ...all.find((l) => l.id === id), timezone: 'America/Tijuana', receipt: {} },
    });
  });
  return all.map((l) => l.id);
}
const placesAsked = (asked: URL[]) =>
  asked
    .filter((u) => u.pathname.endsWith('/v1/shifts'))
    .map((u) => u.searchParams.get('location_id'));

test('a manager of one branch asks only for that branch, with no other to pick (C5)', async ({
  page,
}) => {
  const asked = await serve(page, [reportOf('closed_day')]);
  const [mine] = await branches(page, 1);
  await signInDemo(page, 'gerente');
  await openCortes(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByLabel('Sucursal')).toHaveCount(0);
  expect([...new Set(placesAsked(asked))]).toEqual([mine]);
  // closed at 14:03 in Mexico City: the branch's own clock
  await expect(rows(page)).toContainText('12:03');
});

test('with two branches, the list is of the one picked', async ({ page }) => {
  const asked = await serve(page, [reportOf('closed_day')]);
  const [first, second] = await branches(page, 2);
  await signInDemo(page, 'gerente');
  await openCortes(page);
  await expect(rows(page)).toHaveCount(1);
  expect([...new Set(placesAsked(asked))]).toEqual([first]);
  await page.getByLabel('Sucursal').selectOption({ label: 'Norte' });
  await expect.poll(() => placesAsked(asked).at(-1)).toBe(second);
  await expect(rows(page)).toHaveCount(1);
});

test('a corte held for a manager says so, on a phone too', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(page, [reportOf('recount_pin_held')]);
  await signInDemo(page, 'dueño');
  await openCortes(page);
  await expect(rows(page).getByText('En revisión')).toBeVisible();
});

/** The same corte as `many` shifts, so the list is longer than what is read at a time. */
const many = (report: ShiftReport, count: number): ShiftReport[] =>
  Array.from({ length: count }, (_, n) => ({
    ...report,
    shift: { ...report.shift, id: `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}` },
  }));
const older = (page: Page) => page.getByRole('button', { name: 'Ver más cortes' });
const reportsAsked = (asked: URL[]) =>
  new Set(asked.filter((u) => /\/v1\/shifts\/./.test(u.pathname)).map((u) => u.pathname)).size;

test('a recount is read again with other dates, and the cash a waiter still holds is said', async ({
  page,
}) => {
  const report = structuredClone(reportOf('hand_ins_flood'));
  const closed = reportOf('closed_day');
  const shown: ShiftReport = { ...report, shift: closed.shift, counted_cash: report.expected_cash };
  const served = [{ ...shown, difference: -9500 as typeof report.expected_cash }];
  await serve(page, served);
  await signInDemo(page, 'dueño');
  await openCortes(page);
  await expect(rows(page)).toContainText('Faltó $95.00');
  served[0] = { ...shown, difference: 0 as typeof report.expected_cash };
  await pickPeriod(page, 'Este mes');
  await expect(rows(page)).toContainText('Cuadra');
  await rows(page).getByRole('button').click();
  await expect(panel(page).locator('.corte-head')).toContainText('por entregar');
  await expect(panel(page)).toContainText('Sin detalle');
  expect(sum(await linesOf(panel(page)))).toBe(report.expected_cash);
});

test('the list is of the dates chosen, 30 at a time; a failure keeps it and can be retried', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-30T12:00:00-06:00'));
  const asked = await serve(page, many(reportOf('closed_day'), 35));
  await signInDemo(page, 'dueño');
  await openCortes(page);
  await expect(rows(page)).toHaveCount(30);
  const lists = () => asked.filter((u) => u.pathname.endsWith('/v1/shifts'));
  expect(lists().at(-1)?.searchParams.get('start')).toBe('2026-12-24');
  expect(lists().at(-1)?.searchParams.get('end')).toBe('2026-12-30');
  expect(reportsAsked(asked)).toBe(30);
  await page.route(/\/v1\/shifts\?/, (route) => route.abort());
  await older(page).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(rows(page)).toHaveCount(30);
  await page.unroute(/\/v1\/shifts\?/);
  await serve(page, many(reportOf('closed_day'), 35));
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(rows(page)).toHaveCount(35);
  await expect(older(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Comparar', exact: true })).toHaveCount(0);
});

test('on a Monday the corte of last night is there; a period somebody chose stays', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-28T09:00:00-06:00'));
  const asked = await serve(page, [reportOf('closed_day')]);
  const last = () => {
    const q = asked.filter((u) => u.pathname.endsWith('/v1/shifts')).at(-1)?.searchParams;
    return [q?.get('start'), q?.get('end')];
  };
  await signInDemo(page, 'dueño');
  await openCortes(page);
  await expect.poll(last).toEqual(['2026-12-22', '2026-12-28']);
  await expect(periodSelect(page)).toHaveValue('custom');
  // nobody chose it: Ventas is still of this week
  await page.getByRole('tab', { name: 'Ventas' }).click();
  await expect(periodSelect(page)).toHaveValue('week');
  await pickPeriod(page, 'Este mes');
  await pickPeriod(page, 'Esta semana');
  await page.getByRole('tab', { name: 'Cortes' }).click();
  await expect(periodSelect(page)).toHaveValue('week');
  await expect.poll(last).toEqual(['2026-12-28', '2026-12-28']);
});

test('cortes of other dates never stay under the new ones', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-30T12:00:00-06:00'));
  await serve(page, [reportOf('closed_day')]);
  await signInDemo(page, 'dueño');
  await openCortes(page);
  await expect(rows(page)).toHaveCount(1);
  await page.route(/\/v1\/shifts\?/, (route) =>
    route.fulfill({ json: { items: [], next_cursor: null } }),
  );
  await pickPeriod(page, 'Mes pasado');
  await expect(page.getByText('Sin cortes en estas fechas')).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});
