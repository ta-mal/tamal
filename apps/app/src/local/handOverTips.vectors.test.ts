import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { waiterAt } from './handOvers';
import { myShiftOf } from './myShift';

/**
 * #1806 "propina-quien-cobra" (waiter loop r45), read as on the server: both suites read the same
 * cases (`packages/api-contracts/vectors/hand_over_tips.json`, `test_hand_over_tips_1806.py`). A
 * tip is whoever held the table when the guest paid; Mi turno adds up each person's tips by that
 * rule and lists the tables she handed on that someone else holds now, with who ("propina:
 * Pepe"). The server's marks are given as it stores them; every order of the events reads the
 * same.
 */
type PayRow = [number, number, number, number, number];
type MoveRow = [number, number, number, string, string, string];
interface Case {
  name: string;
  orders: number[];
  devices: { device: number; payments: PayRow[]; moves: MoveRow[] }[];
  unproven: number[];
  expect: {
    waiter_at: [number, string][];
    tips: Record<string, number>;
    handed: Record<string, [number, string][]>;
  };
}
const V = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/hand_over_tips.json', import.meta.url),
    'utf-8',
  ),
) as { people: Record<string, number>; cases: Case[] };

/** `UUID(int=n)` spelled as Python spells it. */
const uuidOf = (n: number): string => {
  const hex = n.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const uid = (kind: number, n: number): string => uuidOf(kind * 1_000_000 + n);
const who = (name: string): string => uuidOf(V.people[name] ?? 0);
const T0 = Date.parse('2026-12-01T14:00:00-06:00');
const at = (t: number): string => new Date(T0 + t * 1000).toISOString();
const LOCATION = uuidOf(1);
const TODAY = '2026-12-01';
const NAMES = new Map(Object.keys(V.people).map((name) => [who(name), name]));

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

/** The orders as the server stores them, with the events of each in the order given. */
function ordersOf(c: Case, shuffle: (events: OrderEvent[]) => OrderEvent[]): Order[] {
  const marked = new Set(c.unproven);
  const moves = c.devices.flatMap(({ device, moves: rows }) =>
    rows.map(([n, k, t, from, to, by]) => ({
      n,
      t,
      to,
      event: {
        id: uid(5, k),
        kind: 'waiter_changed',
        at: at(t),
        by: who(by),
        device_id: uuidOf(20 + device),
        data: { from: who(from), to: who(to) },
        ...(marked.has(k) ? { unproven: true } : {}),
      } as unknown as OrderEvent,
    })),
  );
  const pays = c.devices.flatMap(({ payments }) => payments);
  return c.orders.map((n) => {
    const own = moves.filter((m) => m.n === n).sort((a, b) => a.t - b.t);
    const payments = pays
      .filter(([order]) => order === n)
      .map(
        ([, k, t, amount, tip]) =>
          ({
            id: uid(6, k),
            check_id: uid(1, 1),
            shift_id: uuidOf(3),
            method: 'card',
            amount,
            tip,
            created_at: at(t),
            created_by: uuidOf(12),
            device_id: uuidOf(20),
            reversal: null,
          }) as unknown as Payment,
      );
    const paid = payments.reduce((sum, p) => sum + p.amount, 0);
    return {
      id: uid(9, n),
      location_id: LOCATION,
      business_date: TODAY,
      folio: `A-${String(n).padStart(4, '0')}`,
      channel: 'dine_in',
      status: 'open',
      table_id: uuidOf(400 + n),
      table_label: String(n),
      opened_at: at(0),
      opened_by: who('ana'),
      // the last hand-over that counts on the server's clock; a marked one still moves the floor
      assigned_to: own.at(-1) === undefined ? who('ana') : who(own.at(-1)?.to ?? 'ana'),
      lines: [],
      checks: [],
      payments,
      events: shuffle(own.map((m) => m.event)),
      totals: { total: 10000, paid, due: 10000 - paid, tip: 0 },
    } as unknown as Order;
  });
}

const shiftOf = (orders: Order[], name: string) =>
  myShiftOf({
    orders,
    shifts: [],
    staffId: who(name),
    locationId: LOCATION,
    today: TODAY,
    pendingOrderIds: new Set(),
    staffNames: NAMES,
  });

describe('Mi turno knows whether her "Cambiar mesero" moves the tips (#1806 review round 2)', () => {
  const caseOf = (start: string): Case => {
    const found = V.cases.find((c) => c.name.startsWith(start));
    if (found === undefined) throw new Error(`no vector case "${start}"`);
    return found;
  };
  it('a table counted to her: confirmed', () => {
    const orders = ordersOf(caseOf('Cambiar mesero on one table'), (e) => e);
    expect(shiftOf(orders, 'pepe').open.map((t) => [t.confirmed, t.keeper])).toEqual([
      [true, 'pepe'],
    ]);
  });
  it('a table the floor gives her by a marked hand-over: not confirmed, Ana keeps the tips', () => {
    const orders = ordersOf(caseOf('a hand-over the server cannot prove'), (e) => e);
    expect(shiftOf(orders, 'pepe').open.map((t) => [t.confirmed, t.keeper])).toEqual([
      [false, 'ana'],
    ]);
  });
});

describe('a tip is whoever held the table when the guest paid (#1806)', () => {
  it.each(V.cases)('$name', (c) => {
    const events = ordersOf(c, (e) => e).flatMap((o) => o.events ?? []);
    for (const order of permutations(events)) {
      const orders = ordersOf(c, (own) => order.filter((e) => own.some((x) => x.id === e.id)));
      for (const [k, name] of c.expect.waiter_at) {
        const doc = orders.find((o) => (o.payments ?? []).some((p) => p.id === uid(6, k)));
        const pay = doc?.payments?.find((p) => p.id === uid(6, k));
        expect(doc && pay && waiterAt(doc, Date.parse(pay.created_at))).toBe(who(name));
      }
      // Mi turno: each person's tips, and nobody else has any
      for (const name of Object.keys(V.people)) {
        expect([name, shiftOf(orders, name).tips]).toEqual([name, c.expect.tips[name] ?? 0]);
      }
      // Mi turno: the tables she handed on that someone else holds now, with who
      for (const [name, rows] of Object.entries(c.expect.handed)) {
        expect([
          name,
          shiftOf(orders, name).handedAway.map((row) => [row.orderId, row.to]),
        ]).toEqual([name, rows.map(([n, to]) => [uid(9, n), to])]);
      }
    }
  });
});
