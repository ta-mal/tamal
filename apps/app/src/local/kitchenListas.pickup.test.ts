import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { id } from './fixtures.testing';
import { readyTickets } from './kitchenListas';

/**
 * #1649 with #1673: a take-out for later is off every Cocina list while it is held, "Listas" too.
 * A "Rehacer" on one of its dishes during the hold strikes a ticket the kitchen never had, so
 * "Listas" shows nothing of it until the hold ends ("Mandar ya" or the fire time). Fixed clocks.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const WAITER = id(311);
const STAFF = new Map([[WAITER, false]]);
const LINE = id(901);

const ev = (n: number, kind: string, minutes: number, data: Record<string, unknown>) =>
  ({ id: id(8600 + n), kind, at: at(minutes), by: WAITER, data }) as unknown as OrderEvent;

/** Sent at minute 5 for a pickup at minute 90 (fire time 75), remade at minute 7. */
function heldTakeout(extra: OrderEvent[] = []): Order {
  return {
    ...openOrderOf(1, {
      channel: 'takeout',
      lines: [{ ...lineOf(1, 'Gringa', 6500, { sent_at: at(5) }), id: LINE }],
    }),
    pickup_at: at(90),
    pickup_due_at: at(90),
    events: [
      ev(1, 'sent', 5, { station_id: KITCHEN, line_ids: [LINE] }),
      ev(2, 'line_remade', 7, { line_id: LINE, station_id: KITCHEN }),
      ...extra,
    ],
  };
}

const now = T0_MS + 12 * MINUTE;

describe('"Listas" leaves a held take-out alone (#1649, #1673)', () => {
  it('shows no struck ticket of a take-out still held', () => {
    expect(readyTickets([heldTakeout()], STATIONS, KITCHEN, now, STAFF, new Set(), now)).toEqual(
      [],
    );
  });

  it('shows the struck ticket once "Mandar ya" ended the hold', () => {
    const fired = heldTakeout([ev(3, 'kitchen_fired', 8, {})]);
    const rows = readyTickets([fired], STATIONS, KITCHEN, now, STAFF, new Set(), now);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.replaced).toBe(true);
  });

  it('shows the struck ticket once the fire time passed on the server clock', () => {
    // Pickup at minute 20: the fire time is minute 5, before "now" (minute 12).
    const due = { ...heldTakeout(), pickup_at: at(20), pickup_due_at: at(20) };
    const rows = readyTickets([due], STATIONS, KITCHEN, now, STAFF, new Set(), now);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.replaced).toBe(true);
  });
});
