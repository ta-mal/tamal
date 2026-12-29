import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { kitchenWaitOf } from '../modules/pos/floor/kitchenWait';
import { id } from './fixtures.testing';
import { kitchenTickets, minutesSince } from './kitchenDocs';

/**
 * #1896 (proposed, recommended default, waiter loop r67): a REHACER that replaces a dish the
 * kitchen has not finished keeps the age of what it replaces: same "hace N min" and same place
 * in the queue (oldest first), still marked REHACER. A REHACER of a dish already done is a
 * ticket of its own and counts from its Rehacer. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const WAITER = id(311);
const STAFF = new Map([[WAITER, false]]);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8700 + (serial += 1)),
    kind,
    at: at(minutes),
    by: WAITER,
    data,
  }) as unknown as OrderEvent;

/** Mesa `n`: one Gringa sent at minute `sentMin`, plus `events`. */
function table(n: number, sentMin: number, events: OrderEvent[] = []): Order {
  const lineId = id(1000 + n);
  const send = ev('sent', sentMin, { station_id: KITCHEN, line_ids: [lineId] });
  return {
    ...openOrderOf(n, {
      lines: [{ ...lineOf(n, 'Gringa', 6500, { sent_at: at(sentMin) }), id: lineId }],
    }),
    events: [send, ...events],
  };
}

const now = T0_MS + 20 * MINUTE;
const board = (orders: Order[]) => kitchenTickets(orders, STATIONS, KITCHEN, now, STAFF);

describe('a REHACER that replaces an open ticket keeps its age (#1896)', () => {
  it('reads the original sent time, not the minute of the Rehacer', () => {
    const order = table(1, 5);
    const lineId = order.lines?.[0]?.id ?? '';
    const remade = {
      ...order,
      events: [
        ...(order.events ?? []),
        ev('line_remade', 18, { line_id: lineId, station_id: KITCHEN }),
      ],
    };
    const rehacer = board([remade]).find((t) => t.remake !== null);
    expect(rehacer?.remake?.replaces).toBe(true);
    expect(rehacer?.sentAt).toBe(at(5));
    expect(minutesSince(rehacer?.sentAt ?? '', now)).toBe(15);
  });

  it('sorts where the original was: 3 tickets, the oldest replaced, it stays first', () => {
    const oldest = table(1, 2);
    const lineId = oldest.lines?.[0]?.id ?? '';
    const remade = {
      ...oldest,
      events: [
        ...(oldest.events ?? []),
        ev('line_remade', 18, { line_id: lineId, station_id: KITCHEN }),
      ],
    };
    const tickets = board([table(2, 8), remade, table(3, 12)]);
    // The struck first ticket is not cooked; its REHACER leads the 3 tickets, oldest first.
    expect(tickets).toHaveLength(3);
    expect(tickets[0]?.orderId).toBe(remade.id);
    expect(tickets[0]?.remake?.replaces).toBe(true);
    expect(tickets.map((t) => t.sentAt)).toEqual([at(2), at(8), at(12)]);
  });

  it('a second Rehacer that replaces the first REHACER still keeps the first dish age', () => {
    const order = table(1, 4);
    const lineId = order.lines?.[0]?.id ?? '';
    const first = ev('line_remade', 10, { line_id: lineId, station_id: KITCHEN });
    const second = ev('line_remade', 15, {
      line_id: lineId,
      station_id: KITCHEN,
      replaces: first.id,
    });
    const tickets = board([{ ...order, events: [...(order.events ?? []), first, second] }]);
    const standing = tickets.filter((t) => t.remake !== null);
    expect(standing).toHaveLength(1);
    expect(standing[0]?.remake?.replaces).toBe(true);
    expect(standing[0]?.sentAt).toBe(at(4));
  });

  it('a Rehacer replacing a REHACER of its own counts from its own Rehacer, as the tile does', () => {
    const order = table(1, 5);
    const lineId = order.lines?.[0]?.id ?? '';
    const done = ev('kitchen_ready', 9, { station_id: KITCHEN, line_ids: [lineId] });
    const first = ev('line_remade', 12, { line_id: lineId, station_id: KITCHEN });
    const second = ev('line_remade', 17, {
      line_id: lineId,
      station_id: KITCHEN,
      replaces: first.id,
    });
    const cook = new Map([...STAFF, [WAITER, true]]);
    const remade = { ...order, events: [...(order.events ?? []), done, first, second] };
    const standing = kitchenTickets([remade], STATIONS, KITCHEN, now, cook).filter(
      (t) => t.remake !== null,
    );
    expect(standing).toHaveLength(1);
    expect(standing[0]?.remake?.replaces).toBe(true);
    expect(standing[0]?.sentAt).toBe(at(17));
    const tile = kitchenWaitOf([remade], now, { stations: STATIONS, kitchen: cook });
    expect(tile).toMatchObject({ state: 'waiting', minutes: 3 });
  });

  it("the table's tile already counts the same wait (from the first Enviar), as Cocina now does", () => {
    const order = table(1, 5);
    const lineId = order.lines?.[0]?.id ?? '';
    const remade = {
      ...order,
      events: [
        ...(order.events ?? []),
        ev('line_remade', 18, { line_id: lineId, station_id: KITCHEN }),
      ],
    };
    const tile = kitchenWaitOf([remade], now, { stations: STATIONS, kitchen: STAFF });
    expect(tile).toMatchObject({ state: 'waiting', minutes: 15 });
    const rehacer = board([remade]).find((t) => t.remake !== null);
    expect(minutesSince(rehacer?.sentAt ?? '', now)).toBe(15);
  });

  it('a remake after the dish was marked Listo is a ticket of its own and counts from its Rehacer', () => {
    const order = table(1, 5);
    const lineId = order.lines?.[0]?.id ?? '';
    const done = ev('kitchen_ready', 9, { station_id: KITCHEN, line_ids: [lineId] });
    const remade = ev('line_remade', 18, { line_id: lineId, station_id: KITCHEN });
    const cook = new Map([...STAFF, [WAITER, true]]);
    const rehacer = kitchenTickets(
      [{ ...order, events: [...(order.events ?? []), done, remade] }],
      STATIONS,
      KITCHEN,
      now,
      cook,
    ).find((t) => t.remake !== null);
    expect(rehacer?.remake?.replaces).toBe(false);
    expect(rehacer?.sentAt).toBe(at(18));
  });
});
