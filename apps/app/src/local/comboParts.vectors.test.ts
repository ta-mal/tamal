import { readFileSync } from 'node:fs';
import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { partStationsOf } from './comboParts';
import { readyLineIds, readyPartsOf } from './kitchenRecall';
import { replacementsOf } from './remakeReplaces';

/**
 * #1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): each part of a combo
 * goes to its own station, read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/combo_parts.json`, `test_combo_parts_1725.py`), in every order
 * of arrival.
 */
interface EventSpec {
  id: string;
  kind: string;
  by: string;
  data: Record<string, unknown>;
}
interface LineSpec {
  id: string;
  station: string;
  modifiers: [string, string | null][];
}
interface Case {
  name: string;
  events: EventSpec[];
  expect: {
    ready_parts: [string, string | null][];
    ready: string[];
    replacing: string[];
    first_tickets: string[];
  };
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/combo_parts.json', import.meta.url),
    'utf-8',
  ),
) as {
  people: Record<string, string>;
  staff: Record<string, boolean>;
  stations: Record<string, string>;
  lines: Record<string, LineSpec>;
  parts: Record<string, string[]>;
  ids: Record<string, string>;
  cases: Case[];
};

const STAFF = new Map(
  Object.entries(VECTORS.staff).map(([who, kitchen]) => [VECTORS.people[who] ?? who, kitchen]),
);

const station = (name: string): string => VECTORS.stations[name] ?? name;
const lineId = (name: string): string => VECTORS.lines[name]?.id ?? name;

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

const lineOf = (name: string, spec: LineSpec): OrderLine =>
  ({
    id: spec.id,
    name,
    qty: '1',
    station_id: station(spec.station),
    sent_at: new Date(Date.UTC(2026, 11, 26, 13, 0, 0)).toISOString(),
    modifiers: spec.modifiers.map(([option, at], i) => ({
      group_id: `00000000-0000-0000-0000-0000000007${String(i).padStart(2, '0')}`,
      option_id: `00000000-0000-0000-0000-0000000008${String(i).padStart(2, '0')}`,
      name: option,
      price_delta: 0,
      qty: 1,
      station_id: at === null ? null : station(at),
    })),
  }) as OrderLine;

const LINES = Object.entries(VECTORS.lines).map(([name, spec]) => lineOf(name, spec));

const eventOf = (spec: EventSpec, n: number): OrderEvent =>
  ({
    id: VECTORS.ids[spec.id] ?? spec.id,
    kind: spec.kind,
    at: new Date(Date.UTC(2026, 11, 26, 13, 0, n + 1)).toISOString(),
    by: VECTORS.people[spec.by] ?? spec.by,
    device_id: '00000000-0000-0000-0000-000000000020',
    unproven: false,
    data: Object.fromEntries(Object.entries(spec.data).map(([k, v]) => [k, valueOf(v)])),
  }) as OrderEvent;

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('a combo’s parts read as on the server (#1725)', () => {
  it('each line has the parts the vectors say', () => {
    for (const [name, stations] of Object.entries(VECTORS.parts)) {
      const line = LINES.find((l) => l.id === lineId(name));
      if (line === undefined) throw new Error(`no line ${name}`);
      expect([...partStationsOf(line)].sort()).toEqual(stations.map(station).sort());
    }
  });

  for (const each of VECTORS.cases) {
    it(each.name, () => {
      const events = each.events.map(eventOf);
      const parts = each.expect.ready_parts
        .map(([l, s]) => `${lineId(l)}|${s === null ? '' : station(s)}`)
        .sort();
      const ready = each.expect.ready.map(lineId).sort();
      const replacing = each.expect.replacing.map((x) => VECTORS.ids[x]).sort();
      const first = each.expect.first_tickets.map(lineId).sort();
      for (const arrival of permutations(events)) {
        const order = { id: 'o', lines: LINES, events: arrival } as unknown as Order;
        const found = [...readyPartsOf(order, STAFF)]
          .map(({ lineId: l, part }) => `${l}|${part ?? ''}`)
          .sort();
        expect(found).toEqual(parts);
        expect([...readyLineIds(order, STAFF)].sort()).toEqual(ready);
        const replaced = replacementsOf(order, STAFF);
        expect([...replaced.replacing].sort()).toEqual(replacing);
        expect([...replaced.firstTickets].sort()).toEqual(first);
      }
    });
  }
});
