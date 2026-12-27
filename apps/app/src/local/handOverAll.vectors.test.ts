import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, Payment, Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { heldOrders, mayHandOverAll } from './handOverAll';
import { waiterAt } from './handOvers';
import { holderAtClose } from './waiterSales';

/**
 * #1718 "pasar-todas", read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/hand_over_all.json`, `test_hand_over_all_1718.py`). The
 * server marks a hand-over it cannot prove (`unproven`); here the marks are given as it stores
 * them, and every order of the events must read the same.
 */
type Move = [number, number, string, string, string];
interface Bulk {
  name: string;
  payments: [number, number, number, number][];
  devices: { device: number; moves: Move[] }[];
  unproven: number[];
  assigned_to: string;
  expect: { waiter_at: [number, string][]; holder: string; flagged: boolean };
}
interface Vectors {
  people: Record<string, number>;
  held: {
    name: string;
    holder: string;
    orders: [number, string, string, number][];
    expect: number[];
  }[];
  may: { name: string; me: string; perms: Permission[]; holder: string; expect: boolean }[];
  bulk: Bulk[];
}
const V = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/hand_over_all.json', import.meta.url),
    'utf-8',
  ),
) as Vectors;

/** `UUID(int=n)` spelled as Python spells it. */
const uuidOf = (n: number): string => {
  const hex = n.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
/** `pos_documents.uid(kind, n)`. */
const uid = (kind: number, n: number): string => uuidOf(kind * 1_000_000 + n);
const who = (name: string): string => uuidOf(V.people[name] ?? 0);
const T0 = Date.parse('2026-12-01T14:00:00-06:00');
const at = (t: number): string => new Date(T0 + t * 1000).toISOString();

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('which orders "Pasar todas sus mesas" takes (#1718)', () => {
  it.each(V.held)('$name', (c) => {
    const orders = c.orders.map(
      ([n, holder, status, t]) =>
        ({
          id: uid(9, n),
          status,
          opened_at: at(t),
          assigned_to: who(holder),
        }) as unknown as Order,
    );
    expect(heldOrders(orders, who(c.holder)).map((o) => o.id)).toEqual(
      c.expect.map((n) => uid(9, n)),
    );
  });
});

describe('who is offered it (#1718)', () => {
  it.each(V.may)('$name', (c) => {
    expect(mayHandOverAll(c.perms, who(c.me), who(c.holder))).toBe(c.expect);
  });
});

describe('a bulk hand-over as the server stores it: tips stay with who earned them (#1718)', () => {
  it.each(V.bulk)('$name', (c) => {
    const marked = new Set(c.unproven);
    const events = c.devices.flatMap(({ device, moves }) =>
      moves.map(
        ([n, t, from, to, by]) =>
          ({
            id: uid(5, n),
            kind: 'waiter_changed',
            at: at(t),
            by: who(by),
            device_id: uuidOf(20 + device),
            data: { from: who(from), to: who(to) },
            ...(marked.has(n) ? { unproven: true } : {}),
          }) as unknown as OrderEvent,
      ),
    );
    const payments = c.payments.map(
      ([n, t, amount, tip]) =>
        ({ id: uid(6, n), amount, tip, created_at: at(t) }) as unknown as Payment,
    );
    for (const order of permutations(events)) {
      const doc = {
        id: uid(9, 1),
        status: 'open',
        opened_at: at(0),
        opened_by: who('ana'),
        assigned_to: who(c.assigned_to),
        events: order,
        payments,
        totals: { total: 10000 },
      } as unknown as Order;
      for (const [t, name] of c.expect.waiter_at) {
        expect(waiterAt(doc, Date.parse(at(t)))).toBe(who(name));
      }
      expect(holderAtClose(doc)).toBe(who(c.expect.holder));
    }
  });
});
