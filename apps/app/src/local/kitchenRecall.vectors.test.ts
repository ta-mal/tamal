import { readFileSync } from 'node:fs';
import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { readyLineIds, recalledReadyIds } from './kitchenRecall';

/**
 * #1658 (proposed, recommended default, waiter loop r20): "Volver a cocina" takes a "Listo" back,
 * read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/kitchen_recall.json`, `test_kitchen_recall_1658.py`), in every
 * order of arrival.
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
  expect: { ready: string[]; recalled: string[] };
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/kitchen_recall.json', import.meta.url),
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
    at: new Date(Date.UTC(2026, 11, 26, 13, 0, n)).toISOString(),
    by: VECTORS.people[spec.by] ?? spec.by,
    device_id: '00000000-0000-0000-0000-000000000020',
    unproven: spec.unproven === true,
    data: Object.fromEntries(Object.entries(spec.data).map(([k, v]) => [k, valueOf(v)])),
  }) as OrderEvent;

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('a recall reads as on the server, in every order of arrival (#1658)', () => {
  for (const each of VECTORS.cases) {
    it(each.name, () => {
      const events = each.events.map(eventOf);
      const ready = each.expect.ready.map((x) => VECTORS.lines[x]).sort();
      const recalled = each.expect.recalled.map((x) => VECTORS.ids[x]).sort();
      for (const arrival of permutations(events)) {
        const order = { events: arrival } as Pick<Order, 'events'>;
        expect([...readyLineIds(order, STAFF)].sort()).toEqual(ready);
        expect([...recalledReadyIds(order, STAFF)].sort()).toEqual(recalled);
      }
    });
  }
});
