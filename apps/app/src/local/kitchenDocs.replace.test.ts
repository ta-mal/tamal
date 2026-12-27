import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { id } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { readyTickets } from './kitchenListas';

/**
 * #1673: a remake strikes a dish's ticket only when it shows where the ticket shows (the same
 * station, inside the 12-hour window). One a modified tablet sends to another station, or dates
 * past the window, hides nothing: the cook still sees the dish to make. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const BAR = id(701);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const WAITER = id(311);
const STAFF = new Map([[WAITER, false]]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8500 + (serial += 1)),
    kind,
    at: at(minutes),
    by: WAITER,
    data,
  }) as unknown as OrderEvent;
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1)] });

function orderOf(events: OrderEvent[]): Order {
  return { ...openOrderOf(1, { lines: [lineOf(1, 'Gringa', 6500, { sent_at: at(5) })] }), events };
}

const now = T0_MS + 20 * MINUTE;
const pending = (order: Order, station = KITCHEN) =>
  kitchenTickets([order], STATIONS, station, now, STAFF);

describe('a remake strikes only where it shows (#1673)', () => {
  it('a remake to the same station replaces the open ticket', () => {
    const order = orderOf([sent, ev('line_remade', 7, { line_id: line(1), station_id: KITCHEN })]);
    const tickets = pending(order);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.remake?.replaces).toBe(true);
    expect(readyTickets([order], STATIONS, KITCHEN, now, STAFF)[0]?.replaced).toBe(true);
  });

  it('a remake sent to another station leaves the ticket to cook, unstruck', () => {
    const elsewhere = ev('line_remade', 7, { line_id: line(1), station_id: BAR });
    const order = orderOf([sent, elsewhere]);
    const tickets = pending(order);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.lines[0]?.replaced).toBe(false);
    expect(tickets[0]?.lineIds).toEqual([line(1)]);
    expect(pending(order, BAR)[0]?.remake?.replaces).toBe(false);
    expect(readyTickets([order], STATIONS, KITCHEN, now, STAFF)).toEqual([]);
  });

  it('a junk remake whose id is the dish line id moves nothing: the bar remake strikes nothing', () => {
    const junk = {
      ...ev('line_remade', 6, { line_id: 'no-such-line', station_id: BAR }),
      id: line(1),
    };
    const atBar = ev('line_remade', 7, { line_id: line(1), station_id: BAR });
    const tickets = pending(orderOf([sent, junk, atBar]));
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.lines[0]?.replaced).toBe(false);
    expect(tickets[0]?.lineIds).toEqual([line(1)]);
  });

  it('a dish a modified tablet also sent to another station is struck nowhere', () => {
    const twice = ev('sent', 6, { station_id: BAR, line_ids: [line(1)] });
    const remake = ev('line_remade', 7, { line_id: line(1), station_id: KITCHEN });
    for (const events of [
      [sent, twice, remake],
      [twice, remake, sent],
    ]) {
      const order = orderOf(events);
      expect(pending(order).find((t) => t.remakeIds.length === 0)?.lines[0]?.replaced).toBe(false);
      expect(pending(order, BAR)[0]?.lines[0]?.replaced).toBe(false);
    }
  });

  it('the REHACER that replaces carries the dish\'s "Agotado"; one after Listo does not', () => {
    const DISH = id(600);
    const soldOut = new Set([DISH]);
    const flaggedOrder = (events: OrderEvent[]): Order => ({
      ...openOrderOf(1, {
        lines: [lineOf(1, 'Gringa', 6500, { sent_at: at(5), menu_item_id: DISH })],
      }),
      flags: ['sold_out_sent'],
      events,
    });
    const remake = ev('line_remade', 7, { line_id: line(1), station_id: KITCHEN });
    const shown = kitchenTickets(
      [flaggedOrder([sent, remake])],
      STATIONS,
      KITCHEN,
      now,
      STAFF,
      new Set(),
      soldOut,
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]?.remake?.replaces).toBe(true);
    expect(shown[0]?.lines[0]?.soldOut).toBe(true);
    const listo = ev('kitchen_ready', 6, { station_id: KITCHEN, line_ids: [line(1)] });
    const cook = new Map([...STAFF, [WAITER, true]]);
    const after = kitchenTickets(
      [flaggedOrder([sent, listo, remake])],
      STATIONS,
      KITCHEN,
      now,
      cook,
      new Set(),
      soldOut,
    );
    expect(after).toHaveLength(1);
    expect(after[0]?.remake?.replaces).toBe(false);
    expect(after[0]?.lines[0]?.soldOut).toBe(false);
  });

  it('a remake dated past the 12-hour window leaves the ticket to cook, unstruck', () => {
    const old = ev('line_remade', -13 * 60, { line_id: line(1), station_id: KITCHEN });
    const tickets = pending(orderOf([sent, old]));
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.lines[0]?.replaced).toBe(false);
  });
});
