import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import type { LocalDb } from '../db/types';
import { lineOrigins, originKey } from './lineOrigins';

/**
 * #1621 review (security round 1): what a join's event data can make the origin rule and the
 * joined-bill read do. Event data has no size limit and comes from any device of the business.
 */
const readOrder = vi.hoisted(() => vi.fn<(db: unknown, id: string) => Promise<Order | null>>());
vi.mock('./queries', () => ({ readOrder }));
const { readJoinedBills } = await import('./useJoinedBills');

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const AT = '2026-12-26T16:00:00Z';

function bill(
  id: string,
  table: string,
  lines: string[],
  events: Partial<OrderEvent>[],
  location = uuid(9001),
): Order {
  return {
    id,
    location_id: location,
    table_id: table,
    table_label: table.slice(-1),
    lines: lines.map(
      (line) =>
        ({
          id: line,
          created_at: '2026-12-26T15:00:00Z',
          replaces_line_id: null,
          superseded_by: null,
          void: null,
        }) as unknown as OrderLine,
    ),
    events: events.map((event) => ({ by: 'w', device_id: 'd', ...event }) as OrderEvent),
  } as unknown as Order;
}

describe('a join carrying thousands of dishes', () => {
  it("reads each bill's joins and moves once, not once per dish (stays fast)", () => {
    const count = 3000;
    const [target, middle, first] = [uuid(1), uuid(2), uuid(3)];
    const copies = Array.from({ length: count }, (_, i) => uuid(10_000 + i));
    const middles = Array.from({ length: count }, (_, i) => uuid(20_000 + i));
    const dishes = Array.from({ length: count }, (_, i) => uuid(30_000 + i));
    const join = (from: string, pairs: [string, string][]) => ({
      id: uuid(40_000 + Number(from.slice(-1))),
      kind: 'merged_in' as const,
      at: AT,
      data: { from_order_id: from, copy_of: pairs.map(([copy, dish]) => ({ copy, dish })) },
    });
    // Review round 2: the source bill's table moves are not sorted again for each dish either.
    const moves = Array.from({ length: 2000 }, (_, i) => ({
      id: uuid(60_000 + i),
      kind: 'table_changed' as const,
      at: new Date(Date.parse(AT) - (count - i) * 1000).toISOString(),
      data: { from_table_id: uuid(600 + i), to_table_id: uuid(601 + i) },
    }));
    const bills = new Map([
      [first, bill(first, uuid(503), dishes, moves)],
      [
        middle,
        bill(middle, uuid(502), middles, [
          join(
            first,
            middles.map((copy, i) => [copy, dishes[i] ?? '']),
          ),
        ]),
      ],
    ]);
    const order = bill(target, uuid(501), copies, [
      join(
        middle,
        copies.map((copy, i) => [copy, dishes[i] ?? '']),
      ),
    ]);
    const started = performance.now();
    const found = lineOrigins(order, bills);
    const spent = performance.now() - started;
    const origin = found.byLine.get(copies[0] ?? '');
    expect(origin !== undefined && origin !== 'shared' && originKey(origin)).toBe(uuid(503));
    // Read once per bill this is a few milliseconds; once per dish it was many seconds.
    expect(spent).toBeLessThan(1500);
  });
});

describe('the joined bills the tablet reads', () => {
  it('leaves out a bill of another location and reads each id once', async () => {
    const [target, ours, theirs, loop] = [uuid(1), uuid(2), uuid(3), uuid(4)];
    const named = (from: string) => ({
      id: uuid(50_000 + Number(from.slice(-1))),
      kind: 'merged_in' as const,
      at: AT,
      data: { from_order_id: from, copy_of: [] },
    });
    const held = new Map([
      [ours, bill(ours, uuid(502), [], [named(loop), named(target)])],
      [theirs, bill(theirs, uuid(503), [], [], uuid(9002))],
      [loop, bill(loop, uuid(504), [], [named(ours), named(loop)])],
    ]);
    readOrder.mockImplementation((_db, id) => Promise.resolve(held.get(id) ?? null));
    const order = bill(target, uuid(501), [], [named(ours), named(theirs)]);
    const bills = await readJoinedBills({} as LocalDb, order);
    expect([...bills.keys()].sort()).toEqual([ours, loop]);
    expect(readOrder.mock.calls.map(([, id]) => id).sort()).toEqual([ours, theirs, loop].sort());
  });
});
