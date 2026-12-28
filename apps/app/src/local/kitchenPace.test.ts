import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { MINUTE, T0_MS } from '../modules/pos/floor/orders.testing';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { KITCHEN_SLOW_MIN } from './kitchenDocs';
import { isLate, kitchenPaceOf, lateAsk, PACE_MINUTES } from './kitchenPace';
import { type Actor, addLine, openOrder } from './orderDocs';

/**
 * #1915 (proposed, recommended default, waiter loop r72): the kitchen's pace for a manager, read
 * off the sent and "Listo" times already on the tablet: how many open tickets of the kitchen
 * stations are late (the tiles' slow mark, `KITCHEN_SLOW_MIN`) and the average time from send to
 * "Listo" in the last hour. Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const COCINA = id(700);
const BARRA = id(701);
const STATIONS = [
  { id: COCINA, name: 'Cocina', kind: 'kitchen' },
  { id: BARRA, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const NOW = T0_MS + 30 * MINUTE;

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8700 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    device_id: id(900),
    data,
  }) as unknown as OrderEvent;

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const WAITER: Actor = { by: id(300), deviceId: id(900), now: T0_MS };

/** An order `n` with one dish sent to `station` at `sentMin` and a "Listo" at `readyMin` (if any). */
function ticket(n: number, sentMin: number, readyMin: number | null, station = COCINA): Order {
  const table = { id: id(600 + n), label: String(n) };
  const open = addLine(
    openOrder({ location: LOCATION, folio: `A-100${String(n)}`, table }, WAITER),
    { item: PASTOR },
    { ...WAITER, now: T0_MS + 1000 },
  );
  const dish = id(950 + n);
  const lines = (open.lines ?? []).map((line) => ({ ...line, id: dish, sent_at: at(sentMin) }));
  const events = [
    ...(open.events ?? []),
    ev('sent', sentMin, { station_id: station, line_ids: [dish] }),
    ...(readyMin === null
      ? []
      : [ev('kitchen_ready', readyMin, { station_id: station, line_ids: [dish] })]),
  ];
  return { ...open, lines, events };
}

const pace = (orders: Order[], nowMs = NOW) => kitchenPaceOf(orders, STATIONS, nowMs, STAFF);

describe('the kitchen pace for a manager (#1915)', () => {
  it('counts the open tickets past the slow mark as late, at the mark itself', () => {
    const justAt = ticket(1, 30 - KITCHEN_SLOW_MIN, null);
    const justUnder = ticket(2, 30 - (KITCHEN_SLOW_MIN - 1), null);
    const oldest = ticket(3, 0, null);
    expect(pace([justAt, justUnder, oldest])).toMatchObject({ open: 3, late: 2 });
    expect(pace([justUnder])).toMatchObject({ open: 1, late: 0 });
  });

  it('counts only stations of kind kitchen, and no ticket already Listo', () => {
    const bar = ticket(4, 0, null, BARRA);
    const done = ticket(5, 0, 12);
    expect(pace([bar, done])).toMatchObject({ open: 0, late: 0 });
  });

  it('averages the minutes from send to Listo of the tickets done in the last hour', () => {
    // Done after 12 and 14 minutes; one still open does not count; a bar ticket does not either.
    const orders = [
      ticket(6, 8, 20),
      ticket(7, 10, 24),
      ticket(8, 5, null),
      ticket(9, 0, 3, BARRA),
    ];
    expect(pace(orders)).toMatchObject({ done: 2, averageMin: 13 });
  });

  it('has no average when nothing was marked Listo in the last hour', () => {
    expect(pace([ticket(10, 0, null)])).toMatchObject({ done: 0, averageMin: null });
    const old = ticket(11, 0, 5);
    expect(pace([old], T0_MS + (5 + PACE_MINUTES + 1) * MINUTE)).toMatchObject({
      done: 0,
      averageMin: null,
    });
  });

  it('is "al día" with nothing open', () => {
    expect(pace([])).toEqual({ open: 0, late: 0, done: 0, averageMin: null });
  });

  it('reads one ticket as late by the same rule Cocina uses', () => {
    expect(isLate(at(30 - KITCHEN_SLOW_MIN), NOW)).toBe(true);
    expect(isLate(at(30 - KITCHEN_SLOW_MIN + 1), NOW)).toBe(false);
  });

  it('hands one request from Mesas to Cocina, taken once', () => {
    expect(lateAsk.take()).toBe(false);
    lateAsk.ask();
    expect(lateAsk.take()).toBe(true);
    expect(lateAsk.take()).toBe(false);
  });
});
