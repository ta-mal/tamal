import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { MINUTE, T0_MS } from '../modules/pos/floor/orders.testing';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { LISTAS_MINUTES, readyTickets } from './kitchenListas';
import { recordKitchenRecalled } from './kitchenRecall';
import { type Actor, addLine, openOrder } from './orderDocs';

/**
 * #1658 (proposed, recommended default, waiter loop r20): Cocina's "Listas" lists the station's
 * tickets marked "Listo" in the last 15 minutes, newest first; "Volver a cocina" adds a
 * `kitchen_recalled` naming the "Listo" events of the ticket and the ticket is back among the
 * pending ones in its original age order. Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const COCINA = id(700);
const BARRA = id(701);
const STATIONS = [
  { id: COCINA, name: 'Cocina', kind: 'kitchen' },
  { id: BARRA, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const COOK = id(310);
const SUPPORT = id(313);
const STAFF = new Map([
  [COOK, true],
  [SUPPORT, false],
]);
const NOW = T0_MS + 30 * MINUTE;

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({
    id: id(8500 + (serial += 1)),
    kind,
    at: at(minutes),
    by,
    device_id: id(900),
    data,
  }) as unknown as OrderEvent;

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const WAITER: Actor = { by: id(300), deviceId: id(900), now: T0_MS };

/**
 * A real order `n` (so a new fact can be saved on it) with one dish sent to `station` at
 * `sentMin`, and a "Listo" at each of `readyMin`.
 */
function ticket(n: number, sentMin: number, readyMin: number[], station = COCINA): Order {
  const table = { id: id(600 + n), label: String(n) };
  const open = addLine(
    openOrder({ location: LOCATION, folio: `A-000${String(n)}`, table }, WAITER),
    { item: PASTOR },
    { ...WAITER, now: T0_MS + 1000 },
  );
  const dish = id(950 + n);
  const lines = (open.lines ?? []).map((line) => ({ ...line, id: dish, sent_at: at(sentMin) }));
  const events = [
    ...(open.events ?? []),
    ev('sent', sentMin, { station_id: station, line_ids: [dish] }),
    ...readyMin.map((m) => ev('kitchen_ready', m, { station_id: station, line_ids: [dish] })),
  ];
  return { ...open, lines, events };
}

const listas = (orders: Order[], station = COCINA) =>
  readyTickets(orders, STATIONS, station, NOW, STAFF).map((t) => t.orderId);
const pending = (orders: Order[]) =>
  kitchenTickets(orders, STATIONS, COCINA, NOW, STAFF).map((t) => t.orderId);
const actor = (by: string): Actor => ({ by, deviceId: id(901), now: NOW });

describe('Cocina "Listas" (#1658)', () => {
  const old = ticket(1, 0, [10]); // ready 20 min ago: past the 15 minutes
  const b = ticket(2, 5, [20]);
  const c = ticket(3, 8, [25]);
  const d = ticket(4, 12, []);
  const bar = ticket(5, 6, [26], BARRA);
  const all = [old, b, c, d, bar];

  it('lists what the station marked ready in the last 15 minutes, newest first', () => {
    expect(LISTAS_MINUTES).toBe(15);
    expect(listas(all)).toEqual([c.id, b.id]);
    expect(listas(all, BARRA)).toEqual([bar.id]);
    expect(pending(all)).toEqual([d.id]);
    const row = readyTickets(all, STATIONS, COCINA, NOW, STAFF)[0];
    expect(row?.readyAt).toBe(at(25));
    expect(row?.lines.map((l) => l.id)).toEqual([id(953)]);
  });

  it('"Volver a cocina" brings the ticket back in its original age order', () => {
    const row = readyTickets(all, STATIONS, COCINA, NOW, STAFF).find((t) => t.orderId === b.id);
    if (row === undefined) throw new Error('no row');
    const back = recordKitchenRecalled(
      b,
      { station_id: row.stationId, event_ids: row.eventIds },
      actor(COOK),
    );
    const after = [old, back, c, d, bar];
    expect(pending(after)).toEqual([b.id, d.id]);
    expect(listas(after)).toEqual([c.id]);
    // The "Listo" is not rewritten: the order keeps it, and the recall is one more event.
    expect(back.events?.filter((e) => e.kind === 'kitchen_ready')).toEqual(
      b.events?.filter((e) => e.kind === 'kitchen_ready'),
    );
    expect(back.events?.at(-1)).toMatchObject({
      kind: 'kitchen_recalled',
      by: COOK,
      data: { station_id: COCINA, event_ids: row.eventIds },
    });
  });

  it('two "Listo" taps on one ticket are both taken back by one recall', () => {
    const twice = ticket(6, 9, [21, 22]);
    const [row] = readyTickets([twice], STATIONS, COCINA, NOW, STAFF);
    expect(row?.eventIds).toHaveLength(2);
    expect(row?.readyAt).toBe(at(22));
    const back = recordKitchenRecalled(
      twice,
      { station_id: COCINA, event_ids: row?.eventIds ?? [] },
      actor(COOK),
    );
    expect(pending([back])).toEqual([twice.id]);
  });

  it('a recall by a person without pos.kitchen brings nothing back', () => {
    const row = readyTickets([b], STATIONS, COCINA, NOW, STAFF)[0];
    const back = recordKitchenRecalled(
      b,
      { station_id: COCINA, event_ids: row?.eventIds ?? [] },
      actor(SUPPORT),
    );
    expect(pending([back])).toEqual([]);
    expect(listas([back])).toEqual([b.id]);
  });

  // #1775: a done dish of a table with an allergy still says it in "Listas".
  it("shows a table's allergy on a done dish", () => {
    const done = ticket(6, 5, [20]);
    const marked = {
      ...done,
      events: [
        ...(done.events ?? []),
        { ...ev('table_allergy', 6, { allergens: ['peanut'] }, WAITER.by), note: 'Fresa' },
      ],
    };
    const [view] = readyTickets([marked], STATIONS, COCINA, NOW, STAFF);
    expect(view?.lines.map((l) => l.allergy)).toEqual(['Cacahuate, Fresa']);
  });
});
