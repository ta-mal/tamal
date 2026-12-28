import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { movesOf, readyLineIds } from './kitchenRecall';

/**
 * #1811 (proposed, recommended default "pasar-a-estacion", waiter loop r47): "Pasar a…" moves a dish
 * to another station, read as on the server: both suites read the same cases
 * (`packages/api-contracts/vectors/kitchen_moves.json`, `test_kitchen_moves_1811.py`), in every
 * order of arrival.
 */
interface EventSpec {
  id: string;
  kind: string;
  by: string;
  t: number;
  unproven?: boolean;
  data: Record<string, unknown>;
}
interface LineSpec {
  id: string;
  station: string;
  sent: boolean;
  part?: string;
}
interface Case {
  name: string;
  events: EventSpec[];
  expect: { stations: Record<string, string>; ready: string[] };
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/kitchen_moves.json', import.meta.url),
    'utf-8',
  ),
) as {
  people: Record<string, string>;
  staff: Record<string, boolean>;
  stations: Record<string, string>;
  lines: Record<string, LineSpec>;
  ids: Record<string, string>;
  cases: Case[];
};

const STAFF = new Map(
  Object.entries(VECTORS.staff).map(([who, kitchen]) => [VECTORS.people[who] ?? who, kitchen]),
);
const T0 = Date.UTC(2026, 11, 27, 13, 0, 0);

function idOf(symbol: string): string {
  const [name = '', spelling] = symbol.split('!');
  const found = VECTORS.ids[name] ?? VECTORS.stations[name] ?? VECTORS.lines[name]?.id ?? name;
  return spelling === 'upper' ? found.toUpperCase() : found;
}

const valueOf = (raw: unknown): unknown =>
  Array.isArray(raw)
    ? (raw as unknown[]).map((x) => (typeof x === 'string' ? idOf(x) : x))
    : typeof raw === 'string'
      ? idOf(raw)
      : raw;

const eventOf = (spec: EventSpec): OrderEvent =>
  ({
    id: VECTORS.ids[spec.id] ?? spec.id,
    kind: spec.kind,
    at: new Date(T0 + spec.t * 1000).toISOString(),
    by: VECTORS.people[spec.by] ?? spec.by,
    device_id: '00000000-0000-0000-0000-000000000020',
    unproven: spec.unproven === true,
    data: Object.fromEntries(Object.entries(spec.data).map(([k, v]) => [k, valueOf(v)])),
  }) as OrderEvent;

const LINES = Object.values(VECTORS.lines).map(
  (spec) =>
    ({
      id: spec.id,
      station_id: VECTORS.stations[spec.station],
      sent_at: spec.sent ? new Date(T0).toISOString() : null,
      modifiers:
        spec.part === undefined
          ? []
          : [
              {
                group_id: '00000000-0000-0000-0000-000000000500',
                option_id: '00000000-0000-0000-0000-000000000501',
                name: 'Agua de jamaica',
                station_id: VECTORS.stations[spec.part],
              },
            ],
    }) as unknown as OrderLine,
);

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('a dish moved with "Pasar a…" reads as on the server, in every order of arrival (#1811)', () => {
  for (const each of VECTORS.cases) {
    it(each.name, () => {
      const events = each.events.map(eventOf);
      const stations: Record<string, string | undefined> = {};
      for (const [line, station] of Object.entries(each.expect.stations)) {
        stations[VECTORS.lines[line]?.id ?? line] = VECTORS.stations[station];
      }
      const ready = each.expect.ready.map((x) => VECTORS.lines[x]?.id).sort();
      for (const arrival of permutations(events)) {
        const order = { events: arrival, lines: LINES } as Pick<Order, 'events' | 'lines'>;
        const moved = Object.fromEntries(
          [...movesOf(order, STAFF)].map(([line, move]) => [line, move.stationId]),
        );
        expect(moved).toEqual(stations);
        expect([...readyLineIds(order, STAFF)].sort()).toEqual(ready);
      }
    });
  }
});
