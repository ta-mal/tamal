import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { MINUTE, T0_MS } from '../modules/pos/floor/orders.testing';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { kitchenTickets, recordKitchenReady } from './kitchenDocs';
import { readyTickets } from './kitchenListas';
import { recordDishRecalled, recordKitchenRecalled, takenBackOf } from './kitchenRecall';
import { type Actor, addLine, openOrder } from './orderDocs';

/**
 * #1712 (proposed, recommended default "listo-por-platillo", waiter loop r28): on Cocina each
 * dish of a ticket is marked done on its own (a "Listo" naming its line) and taken back on its
 * own (a recall with `line_ids`). The ticket stays while a dish still cooks, its "Listo" names
 * only what is left, and the last dish sends it to "Listas", where one dish or the whole ticket
 * goes back. Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const COCINA = id(700);
const STATIONS = [{ id: COCINA, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const NOW = T0_MS + 10 * MINUTE;
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const WAITER: Actor = { by: id(300), deviceId: id(900), now: T0_MS };
const GRINGAS = id(951);
const PASTOR_LINE = id(952);
const cook = (minutes: number): Actor => ({
  by: COOK,
  deviceId: id(901),
  now: T0_MS + minutes * MINUTE,
});

/** Mesa 1: 2 Gringas and 1 Pastor sent to Cocina at minute 1. */
function mesa1(): Order {
  const table = { id: id(601), label: '1' };
  let open = openOrder({ location: LOCATION, folio: 'A-0001', table }, WAITER);
  open = addLine(open, { item: GRINGA, qty: 2 }, { ...WAITER, now: T0_MS + 1000 });
  open = addLine(open, { item: PASTOR }, { ...WAITER, now: T0_MS + 2000 });
  const ids = [GRINGAS, PASTOR_LINE];
  const lines = (open.lines ?? []).map((line, i) => ({
    ...line,
    id: ids[i] ?? line.id,
    sent_at: at(1),
  }));
  const sent = {
    id: id(8801),
    kind: 'sent',
    at: at(1),
    by: WAITER.by,
    device_id: id(900),
    data: { station_id: COCINA, line_ids: ids },
  } as unknown as OrderEvent;
  return { ...open, lines, events: [...(open.events ?? []), sent] };
}

const done = (order: Order, lineIds: string[], minutes: number) =>
  recordKitchenReady(order, { station_id: COCINA, line_ids: lineIds }, cook(minutes));
const pending = (order: Order) => kitchenTickets([order], STATIONS, COCINA, NOW, STAFF);
const listas = (order: Order) => readyTickets([order], STATIONS, COCINA, NOW, STAFF);
const lastEvent = (order: Order) => (order.events ?? []).at(-1);

describe('one dish done on Cocina (#1712)', () => {
  it('the Gringas done: the ticket stays, the Gringas read done, its Listo names only the Pastor', () => {
    const order = done(mesa1(), [GRINGAS], 3);
    const [ticket] = pending(order);
    expect(ticket?.lines.map((l) => [l.name, l.done, l.plates])).toEqual([
      ['Gringa', true, 2],
      ['Taco al pastor', false, 1],
    ]);
    expect(ticket?.lineIds).toEqual([PASTOR_LINE]);
    expect(ticket?.lines[0]?.doneBy).toEqual([lastEvent(order)?.id]);
    expect(listas(order)).toEqual([]);
  });

  it('the last dish done: the ticket leaves Cocina and is on Listas with both Listo events', () => {
    const gringas = done(mesa1(), [GRINGAS], 3);
    const both = done(gringas, [PASTOR_LINE], 5);
    expect(pending(both)).toEqual([]);
    const [row] = listas(both);
    expect(row?.eventIds).toEqual([lastEvent(gringas)?.id, lastEvent(both)?.id].sort());
    expect(row?.lines.map((l) => l.doneBy.length)).toEqual([1, 1]);
  });

  it('Deshacer of a done dish takes back only that dish: a recall with line_ids', () => {
    const gringas = done(mesa1(), [GRINGAS], 3);
    const listo = lastEvent(gringas)?.id ?? '';
    const undone = recordDishRecalled(
      gringas,
      { station_id: COCINA, event_ids: [listo], line_id: GRINGAS },
      cook(4),
    );
    expect(lastEvent(undone)).toMatchObject({
      kind: 'kitchen_recalled',
      by: COOK,
      data: { station_id: COCINA, event_ids: [listo], line_ids: [GRINGAS] },
    });
    expect(pending(undone)[0]?.lines.map((l) => l.done)).toEqual([false, false]);
    expect(pending(undone)[0]?.lineIds).toEqual([GRINGAS, PASTOR_LINE]);
  });

  it('one dish back from Listas: the ticket is pending again with the other dish still done', () => {
    const whole = done(mesa1(), [GRINGAS, PASTOR_LINE], 3);
    const listo = lastEvent(whole)?.id ?? '';
    const back = recordDishRecalled(
      whole,
      { station_id: COCINA, event_ids: [listo], line_id: PASTOR_LINE },
      cook(5),
    );
    expect(listas(back)).toEqual([]);
    const [ticket] = pending(back);
    expect(ticket?.lines.map((l) => [l.name, l.done])).toEqual([
      ['Gringa', true],
      ['Taco al pastor', false],
    ]);
    expect(ticket?.lineIds).toEqual([PASTOR_LINE]);
  });

  it('the whole ticket back from Listas brings back every dish, also those done one by one', () => {
    const gringas = done(mesa1(), [GRINGAS], 3);
    const both = done(gringas, [PASTOR_LINE], 5);
    const [row] = listas(both);
    const back = recordKitchenRecalled(
      both,
      { station_id: COCINA, event_ids: row?.eventIds ?? [] },
      cook(6),
    );
    expect(pending(back)[0]?.lines.map((l) => l.done)).toEqual([false, false]);
  });

  it('a dish recall naming thousands of made-up ids keeps only the real "Listo" and its dish', () => {
    const whole = done(mesa1(), [GRINGAS, PASTOR_LINE], 3);
    const listo = lastEvent(whole)?.id ?? '';
    const fakes = Array.from({ length: 400 }, (_, n) => id(20_000 + n));
    const back = recordDishRecalled(
      whole,
      { station_id: COCINA, event_ids: [...fakes, listo], line_id: PASTOR_LINE },
      cook(5),
    );
    const recall = lastEvent(back);
    const crafted = {
      ...back,
      events: (back.events ?? []).map((event) =>
        event.id === recall?.id
          ? { ...event, data: { ...event.data, line_ids: [...fakes, PASTOR_LINE] } }
          : event,
      ),
    };
    const taken = takenBackOf(crafted, STAFF);
    expect([...taken.whole]).toEqual([]);
    expect([...taken.lines].map(([event, dishes]) => [event, [...dishes]])).toEqual([
      [listo, [PASTOR_LINE]],
    ]);
    expect(pending(crafted)[0]?.lineIds).toEqual([PASTOR_LINE]);
  });
});
