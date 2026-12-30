import type { Page, Route } from '@playwright/test';
import { expect } from './base';
import { animationsEnded, navigation, openPlace, signInDemo } from './shell-helpers';

/**
 * The finance lists of one month as the real API answers them (the mock keeps no memory, checks no
 * version and gives one statement whatever the dates): used by the specs of Costos fijos, Nómina
 * and El mes (#2061). Today is Sunday 2026-12-20.
 */
export const TODAY = new Date('2026-12-20T12:00:00-06:00');

/** The one place that knows how to reach these screens. */
export async function openTab(page: Page, name: 'Costos fijos' | 'Nómina' | 'El mes') {
  await signInDemo(page, 'dueño');
  await openPlace(page, 'Finanzas');
  const tab = page.getByRole('tab', {
    name: name === 'El mes' ? /^(El mes|Resumen mensual)$/ : name,
  });
  const expenses = page.getByRole('button', { name: 'Gastos y nómina' });
  await expect(tab.or(expenses).first()).toBeVisible();
  if ((await tab.count()) === 0) {
    const inNav = navigation(page).getByRole('button', { name: 'Gastos y nómina' });
    await ((await inNav.count()) > 0 ? inNav : expenses).click();
  }
  await tab.click();
  await animationsEnded(page);
}

export const id = (n: number) => `0190c000-0000-7000-8000-${String(n).padStart(12, '0')}`;
export const CENTRO = id(90);
export const NORTE = id(92);

type Json = Record<string, unknown>;
interface Row extends Json {
  id: string;
  version: number;
}
export interface Cost extends Row {
  location_id: string;
  category_id: string;
  name: string;
  amount: number;
  starts_on: string;
  ends_on: string | null;
}
export interface Pay extends Row {
  location_id: string;
  period_start: string;
  period_end: string;
  amount: number;
}

const category = (n: number, name: string, color: string) => ({
  id: id(n),
  name,
  color,
  kind: 'fixed',
  version: 1,
});
const CATEGORIES = [
  category(1, 'Renta', 'naranja'),
  category(2, 'Luz, agua y gas', 'celeste'),
  category(3, 'Limpieza', 'lima'),
];

export const cost = (
  n: number,
  name: string,
  cat: number,
  amount: number,
  over: Json = {},
): Cost => ({
  id: id(200 + n),
  location_id: CENTRO,
  category_id: id(cat),
  name,
  amount,
  period: 'monthly',
  proration: 'open_days',
  starts_on: '2026-01-01',
  ends_on: null,
  version: 1,
  ...over,
});
export const pay = (
  n: number,
  start: string,
  end: string,
  amount: number,
  over: Json = {},
): Pay => ({
  id: id(300 + n),
  location_id: CENTRO,
  period_start: start,
  period_end: end,
  amount,
  area: null,
  note: null,
  version: 1,
  ...over,
});
const expense = (n: number, day: string, cat: number, amount: number) => ({
  id: id(400 + n),
  location_id: CENTRO,
  category_id: id(cat),
  amount,
  business_date: day,
  payment_method: 'cash',
  description: null,
  cash_movement_id: null,
  created_by: id(91),
  created_at: `${day}T18:00:00Z`,
  version: 1,
});

/**
 * By month, what the income statement says of each category, expenses included. The fixed costs
 * are the server's: $29,000.00 is 93,548 centavos a day in December and $6,650.00 is 21,451, so
 * 20 days are $18,709.60 and $4,290.20 (`app.spread_over_days`). November is whole, and the
 * $3,000.00 of Fumigación ended on the 15th: 15 of 30 days.
 */
const SAID: Record<string, [category: number, amount: number][]> = {
  '2026-12': [
    [1, 1_870_960],
    [2, 429_020 + 12_345],
    [3, 62_000],
  ],
  '2026-11': [
    [1, 2_900_000],
    [2, 665_000],
    [3, 150_000 + 9_900],
  ],
};

const refuse = (route: Route, status: number, code: string, message_es: string) =>
  route.fulfill({ status, json: { error: { code, message: code, message_es } } });

export interface Api {
  costs: Cost[];
  payroll: Pay[];
  /** What happens to the next writes: they are stored, and their answer is lost or a proxy's. */
  lose: 'no' | 'network' | 'proxy';
  /** Every read of these lists fails. */
  deaf: boolean;
  writes: { method: string; key: string | undefined; body: Json }[];
}

export async function serveLedger(
  page: Page,
  { branches = 1, ...over }: Partial<Api> & { branches?: 1 | 2 } = {},
): Promise<Api> {
  const api: Api = {
    costs: [
      cost(1, 'Renta del local', 1, 2_900_000),
      cost(2, 'Luz', 2, 665_000),
      cost(3, 'Fumigación', 3, 300_000, { ends_on: '2026-11-15' }),
    ],
    payroll: [
      pay(1, '2026-11-23', '2026-11-29', 2_590_000),
      pay(2, '2026-11-30', '2026-12-06', 2_450_000),
      pay(3, '2026-12-07', '2026-12-13', 2_770_000),
    ],
    lose: 'no',
    deaf: false,
    writes: [],
    ...over,
  };
  const expenses = [
    expense(1, '2026-12-05', 2, 12_345),
    expense(2, '2026-12-16', 3, 40_000),
    expense(3, '2026-12-18', 3, 22_000),
    expense(4, '2026-11-20', 3, 9_900),
  ];
  const answered = new Map<string, Row>();
  const query = (route: Route) => new URL(route.request().url()).searchParams;
  const list = (route: Route, items: readonly unknown[]) =>
    api.deaf ? route.abort() : route.fulfill({ json: { items, next_cursor: null } });
  const inPlace = (route: Route) => (r: { location_id: string }) =>
    (query(route).get('location_id') ?? r.location_id) === r.location_id;
  /** Stored; what comes back is up to `lose`. */
  const answer = (route: Route, status: number, json?: Row) => {
    if (api.lose === 'network') return route.abort();
    if (api.lose === 'proxy')
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<html>Espera</html>' });
    return json === undefined ? route.fulfill({ status }) : route.fulfill({ status, json });
  };
  const create = (route: Route, make: (body: Json) => Row, keep: (row: Row) => void) => {
    const request = route.request();
    const key = request.headers()['idempotency-key'];
    const body = request.postDataJSON() as Json;
    api.writes.push({ method: 'POST', key, body });
    const mark = `${String(key)} ${JSON.stringify(body)}`;
    let made = answered.get(mark);
    if (made === undefined) {
      made = make(body);
      answered.set(mark, made);
      keep(made);
    }
    return answer(route, 201, made);
  };
  const change = <T extends Row>(route: Route, rows: T[], apply: (was: T, body: Json) => T) => {
    const request = route.request();
    const was = rows.find((r) => request.url().includes(r.id));
    if (request.method() === 'GET')
      return api.deaf
        ? route.abort()
        : was === undefined
          ? refuse(route, 404, 'not_found', 'Ya no existe.')
          : route.fulfill({ json: was });
    const body = (request.method() === 'PATCH' ? request.postDataJSON() : {}) as Json;
    api.writes.push({ method: request.method(), key: undefined, body });
    if (was === undefined) return refuse(route, 404, 'not_found', 'Ya no existe.');
    if (request.method() === 'DELETE') {
      rows.splice(rows.indexOf(was), 1);
      return answer(route, 204);
    }
    if (body.version !== was.version)
      return refuse(route, 409, 'version_conflict', 'Este registro cambió.');
    return answer(route, 200, apply(was, body));
  };
  const replace = <T extends Row>(rows: T[], was: T, next: Json): T => {
    const now = { ...was, ...next, version: was.version + 1 };
    rows[rows.indexOf(was)] = now;
    return now;
  };

  await page.route(/\/v1\/locations(\?|$)/, async (route) => {
    const body = (await (await route.fetch()).json()) as { items: Json[] };
    const one = (each: string, name: string) => ({ ...body.items[0], id: each, name });
    return route.fulfill({
      json: {
        items: [one(CENTRO, 'Centro'), ...(branches === 2 ? [one(NORTE, 'Norte')] : [])],
        next_cursor: null,
      },
    });
  });
  await page.route('**/v1/finance/expense-categories*', (route) => list(route, CATEGORIES));
  await page.route(/\/v1\/finance\/expenses\?/, (route) => {
    const [start, end] = [query(route).get('start') ?? '', query(route).get('end') ?? '9'];
    return list(
      route,
      expenses
        .filter(inPlace(route))
        .filter((e) => e.business_date >= start && e.business_date <= end),
    );
  });
  await page.route('**/v1/finance/income-statement?*', async (route) => {
    if (api.deaf) return route.abort();
    const body = (await (await route.fetch()).json()) as { total: { lines: Json } };
    const said = SAID[(query(route).get('start') ?? '').slice(0, 7)] ?? [];
    const here = inPlace(route)({ location_id: CENTRO }) ? said : [];
    body.total.lines.expenses_by_category = here.map(([cat, amount]) => ({
      category_id: id(cat),
      name: 'x',
      amount,
    }));
    return route.fulfill({ json: body });
  });
  await page.route(/\/v1\/finance\/recurring-expenses(\?|$)/, (route) => {
    if (route.request().method() === 'POST')
      return create(
        route,
        (body) => ({ ...cost(50, '', 1, 0), ...body, id: id(250 + api.costs.length) }),
        (made) => api.costs.push(made as Cost),
      );
    const all = query(route).get('include_inactive') === 'true';
    return list(
      route,
      api.costs
        .filter(inPlace(route))
        .filter((c) => all || c.ends_on === null || c.ends_on >= '2026-12-20'),
    );
  });
  await page.route('**/v1/finance/recurring-expenses/*', (route) =>
    change(route, api.costs, (was, body) => {
      // a new amount ends the row and starts another, as the API does
      if (body.amount === undefined || was.starts_on >= '2026-12-20')
        return replace(api.costs, was, body);
      replace(api.costs, was, { ends_on: '2026-12-19' });
      const next = { ...was, ...body, id: id(270), starts_on: '2026-12-20', version: 1 };
      api.costs.push(next);
      return next;
    }),
  );
  await page.route(/\/v1\/finance\/payroll(\?|$)/, (route) => {
    if (route.request().method() === 'POST') {
      return create(
        route,
        (body) => ({ ...pay(50, '', '', 0), ...body, id: id(350 + api.payroll.length) }),
        (made) => api.payroll.push(made as Pay),
      );
    }
    const [start, end] = [query(route).get('start') ?? '', query(route).get('end') ?? '9'];
    return list(
      route,
      api.payroll
        .filter(inPlace(route))
        .filter((p) => p.period_start <= end && p.period_end >= start),
    );
  });
  await page.route('**/v1/finance/payroll/*', (route) =>
    change(route, api.payroll, (was, body) => replace(api.payroll, was, body)),
  );
  return api;
}

/** Types an amount on the keypad: '1250' is $12.50. */
export async function typeAmount(page: Page, digits: string) {
  for (const d of digits)
    await page.getByRole('dialog').getByRole('button', { name: d, exact: true }).click();
}

/** What leaves the card at the right, on a narrow phone. */
export const outside = (page: Page) =>
  page.locator('.expenses').evaluate((card) => {
    const edge = card.getBoundingClientRect().right;
    return [...card.querySelectorAll('*')]
      .filter((e) => !e.closest('.sr-only') && e.getBoundingClientRect().right > edge + 0.5)
      .map((e) => e.getAttribute('class') ?? e.tagName);
  });
