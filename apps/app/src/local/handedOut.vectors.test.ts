import { readFileSync } from 'node:fs';
import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { addOnOf, awaitingPickup, handedOutAtMs } from './handedOut';

/**
 * #1817 "para-llevar-en-mesas": what waits on Mesas, read as on the server. Both suites read the
 * same cases (`packages/pos-core/tests/vectors/handed_out.json`, `test_handed_out_1817.py`); the
 * server's merge is a union of events by id, so here every order of the merged events must read
 * the same.
 */
interface EventSpec {
  kind: OrderEvent['kind'];
  t: number;
  device?: number;
  by?: string;
  data?: Record<string, unknown>;
}
interface Expect {
  awaiting: boolean;
  handed_out_at: number | null;
  add_on_of?: string | null;
  picked_up_events?: number;
}
interface Vectors {
  people: Record<string, number>;
  cases: {
    name: string;
    order: { channel: Order['channel']; status: Order['status']; events: EventSpec[] };
    expect: Expect;
  }[];
  merge: { name: string; devices: EventSpec[][]; expect: Expect }[];
}
const V = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/handed_out.json', import.meta.url),
    'utf-8',
  ),
) as Vectors;

/** `UUID(int=n)` spelled as Python spells it. */
const uuidOf = (n: number): string => {
  const hex = n.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
/** `pos_documents.uid(kind, n, device)`. */
const uid = (kind: number, n: number, device = 0): string =>
  uuidOf(device * 1_000_000_000 + kind * 1_000_000 + n);
const T0 = Date.parse('2026-12-01T14:00:00-06:00');
const at = (t: number): string => new Date(T0 + t * 1000).toISOString();
const ORDER_ID = uid(9, 2);
const LINE_ID = uid(2, 1);

function eventOf(n: number, spec: EventSpec): OrderEvent {
  const data = JSON.parse(
    JSON.stringify(spec.data ?? {})
      .replaceAll('"SELF"', `"${ORDER_ID}"`)
      .replaceAll('"LINE"', `"${LINE_ID}"`),
  ) as NonNullable<OrderEvent['data']>;
  return {
    id: uid(7, n, spec.device ?? 0),
    kind: spec.kind,
    at: at(spec.t),
    by: uuidOf(V.people[spec.by ?? 'beto'] ?? 0),
    device_id: uuidOf(20 + (spec.device ?? 0)),
    data,
  };
}

function orderOf(channel: Order['channel'], status: Order['status'], events: OrderEvent[]) {
  return { id: ORDER_ID, channel, status, events } as unknown as Order;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('what waits on Mesas reads alike on the server and the tablet (#1817)', () => {
  it.each(V.cases)('$name', (c) => {
    const events = c.order.events.map((spec, i) => eventOf(i + 1, spec));
    for (const order of permutations(events)) {
      const doc = orderOf(c.order.channel, c.order.status, order);
      expect(awaitingPickup(doc)).toBe(c.expect.awaiting);
      expect(handedOutAtMs(doc)).toBe(
        c.expect.handed_out_at === null ? null : Date.parse(at(c.expect.handed_out_at)),
      );
      expect(addOnOf(doc)).toBe(c.expect.add_on_of ?? null);
    }
  });
});

describe('two devices in any order end the same (#1817)', () => {
  const base = [
    eventOf(1, { kind: 'opened', t: 0 }),
    eventOf(2, { kind: 'sent', t: 1 }),
    eventOf(3, { kind: 'closed', t: 60 }),
  ];
  it.each(V.merge)('$name', (c) => {
    // The union by id of the base and each device's events, in every order of arrival.
    const pushes = c.devices.map((events) => events.map((spec, i) => eventOf(i + 1, spec)));
    for (const arrival of permutations(pushes)) {
      const byId = new Map(base.map((event) => [event.id, event]));
      for (const push of arrival) for (const event of push) byId.set(event.id, event);
      const doc = orderOf('takeout', 'closed', [...byId.values()]);
      expect(awaitingPickup(doc)).toBe(c.expect.awaiting);
      expect(handedOutAtMs(doc)).toBe(
        c.expect.handed_out_at === null ? null : Date.parse(at(c.expect.handed_out_at)),
      );
      expect((doc.events ?? []).filter((event) => event.kind === 'picked_up')).toHaveLength(
        c.expect.picked_up_events ?? 0,
      );
    }
  });
});
