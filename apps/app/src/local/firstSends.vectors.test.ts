import { readFileSync } from 'node:fs';
import type { OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { ticketLines } from './firstSends';

/**
 * TM-2126 (waiter loop r122): which dishes each `sent` event's ticket draws, read as on the
 * server: both suites read the same cases (`packages/pos-core/tests/vectors/kitchen_tickets.json`,
 * `test_kitchen_tickets_2126.py`), in every order of arrival.
 */
interface EventSpec {
  id: string;
  at: number;
  station: string | null;
  device: string;
  by: string;
  line_ids: string[];
}
interface Case {
  name: string;
  events: EventSpec[];
  expect: Record<string, string[]>;
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/kitchen_tickets.json', import.meta.url),
    'utf-8',
  ),
) as {
  people: Record<string, string>;
  devices: Record<string, string>;
  stations: Record<string, string>;
  lines: Record<string, string>;
  ids: Record<string, string>;
  cases: Case[];
};

const T0 = Date.UTC(2026, 11, 1, 20, 0, 0);
const value = (table: Record<string, string>, name: string): string => table[name] ?? name;

function eventOf(spec: EventSpec): OrderEvent {
  return {
    id: value(VECTORS.ids, spec.id),
    kind: 'sent',
    at: new Date(T0 + spec.at * 1000).toISOString(),
    by: value(VECTORS.people, spec.by),
    device_id: value(VECTORS.devices, spec.device),
    data: {
      ...(spec.station === null ? {} : { station_id: value(VECTORS.stations, spec.station) }),
      line_ids: spec.line_ids.map((name) => value(VECTORS.lines, name)),
    },
  } as unknown as OrderEvent;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

/** As the server reads an event's station: `data.station_id` as written. */
const rawStation = (event: OrderEvent): string | null => {
  const named: unknown = event.data?.station_id;
  return typeof named === 'string' ? named : null;
};

describe('the kitchen_tickets vectors (TM-2126)', () => {
  for (const testCase of VECTORS.cases) {
    it(testCase.name, () => {
      const events = testCase.events.map(eventOf);
      const want = new Map(
        Object.entries(testCase.expect).map(([name, lines]) => [
          value(VECTORS.ids, name),
          lines.map((line) => value(VECTORS.lines, line)),
        ]),
      );
      for (const arrival of permutations(events)) {
        expect(ticketLines({ events: arrival }, rawStation)).toEqual(want);
      }
    });
  }
});
