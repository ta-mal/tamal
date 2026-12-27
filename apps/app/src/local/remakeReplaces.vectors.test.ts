import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { remakeTotals } from './corteRemakes';
import { replacementsOf, replacesFor } from './remakeReplaces';

/**
 * #1673 (proposed, recommended default, waiter loop r22): what a "Rehacer" replaces in Cocina,
 * read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/remake_replaces.json`, `test_remake_replaces_1673.py`), in
 * every order of arrival, with the corte's remake count.
 */
interface EventSpec {
  id: string;
  kind: string;
  by: string;
  unproven?: boolean;
  data: Record<string, unknown>;
}
interface Case {
  name: string;
  events: EventSpec[];
  expect: {
    first: string[];
    remakes: string[];
    replacing: string[];
    ready?: string[];
    count: number;
  };
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/remake_replaces.json', import.meta.url),
    'utf-8',
  ),
) as {
  people: Record<string, string>;
  staff: Record<string, boolean>;
  lines: Record<string, string>;
  ids: Record<string, string>;
  cases: Case[];
};

const STAFF = new Map(
  Object.entries(VECTORS.staff).map(([who, kitchen]) => [VECTORS.people[who] ?? who, kitchen]),
);

function idOf(symbol: string): string {
  const [name = '', spelling] = symbol.split('!');
  const found = VECTORS.ids[name] ?? VECTORS.lines[name] ?? name;
  return spelling === 'upper' ? found.toUpperCase() : found;
}

const valueOf = (raw: unknown): unknown =>
  Array.isArray(raw)
    ? (raw as unknown[]).map((x) => (typeof x === 'string' ? idOf(x) : x))
    : typeof raw === 'string'
      ? idOf(raw)
      : raw;

const eventOf = (spec: EventSpec, n: number): OrderEvent =>
  ({
    id: VECTORS.ids[spec.id] ?? spec.id,
    kind: spec.kind,
    at: new Date(Date.UTC(2026, 11, 26, 13, 1, n)).toISOString(),
    by: VECTORS.people[spec.by] ?? spec.by,
    device_id: '00000000-0000-0000-0000-000000000020',
    unproven: spec.unproven === true,
    data: Object.fromEntries(Object.entries(spec.data).map(([k, v]) => [k, valueOf(v)])),
  }) as OrderEvent;

const LINES = Object.values(VECTORS.lines).map(
  (id) => ({ id, sent_at: '2026-12-26T13:00:30.000Z', void: null }) as unknown as OrderLine,
);

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('what a Rehacer replaces reads as on the server, in every order of arrival (#1673)', () => {
  for (const each of VECTORS.cases) {
    it(each.name, () => {
      const events = each.events.map(eventOf);
      const first = each.expect.first.map((x) => VECTORS.lines[x]).sort();
      const remakes = each.expect.remakes.map((x) => VECTORS.ids[x]).sort();
      const replacing = each.expect.replacing.map((x) => VECTORS.ids[x]).sort();
      const ready = (each.expect.ready ?? []).map((x) => VECTORS.lines[x]).sort();
      for (const arrival of permutations(events)) {
        const order = { id: 'o1', lines: LINES, events: arrival } as unknown as Order;
        const got = replacementsOf(order, STAFF);
        expect([...got.firstTickets].sort()).toEqual(first);
        expect([...got.remakes].sort()).toEqual(remakes);
        expect([...got.replacing].sort()).toEqual(replacing);
        expect([...got.ready].sort()).toEqual(ready);
        expect(remakeTotals([order]).count).toBe(each.expect.count);
      }
    });
  }
});

describe('what a new Rehacer names in data.replaces (#1673)', () => {
  const remake = (id: string, data: Record<string, unknown>, unproven = false) =>
    eventOf({ id, kind: 'line_remade', by: 'waiter', unproven, data }, id === 'M1' ? 1 : 2);
  const orderOf = (events: OrderEvent[]) =>
    ({ id: 'o1', lines: LINES, events }) as unknown as Order;

  it('the newest REHACER of the dish no other remake replaces', () => {
    const m1 = remake('M1', { line_id: 'L1' });
    expect(replacesFor(orderOf([]), VECTORS.lines.L1 ?? '')).toBeNull();
    expect(replacesFor(orderOf([m1]), VECTORS.lines.L1 ?? '')).toBe(m1.id);
    const m2 = remake('M2', { line_id: 'L1', replaces: 'M1' });
    expect(replacesFor(orderOf([m1, m2]), VECTORS.lines.L1 ?? '')).toBe(m2.id);
  });

  it('skips a remake the server could not prove: it replaced nothing, so the one before stands', () => {
    const m1 = remake('M1', { line_id: 'L1' });
    const m2 = remake('M2', { line_id: 'L1', replaces: 'M1' }, true);
    expect(replacesFor(orderOf([m1, m2]), VECTORS.lines.L1 ?? '')).toBe(m1.id);
    expect(replacesFor(orderOf([m2]), VECTORS.lines.L1 ?? '')).toBeNull();
  });
});
