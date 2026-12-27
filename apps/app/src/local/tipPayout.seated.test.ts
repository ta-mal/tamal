import type { Order, OrderEvent, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { tableWhen } from './lineOrigins';
import { owedByDrawer } from './tipPayout';

/**
 * #1693 (security review round 1; #1643's first half): a cash tip rung into the drawer is owed
 * to the waiter only when the order had a table when it was paid. A bar tab seated later (no PIN)
 * leaves the drawer's tip the drawer's, and "Deshacer" of a seated table does not take a tip
 * away from its waiter. The server's `table_when` and `owed_by_drawer`.
 */

const PEDRO = id(11);
const MARISOL = id(13);
const MESA = id(400);

function cashTip(n: number, at: string): Payment {
  return {
    id: id(8000 + n),
    check_id: id(6000 + n),
    shift_id: id(700),
    method: 'cash',
    amount: 2000,
    tip: 500,
    at_table: false,
    created_at: at,
    created_by: MARISOL,
    device_id: id(900),
  } as Payment;
}

function move(n: number, at: string, data: OrderEvent['data']): OrderEvent {
  return {
    id: id(7000 + n),
    kind: 'table_changed',
    at,
    by: PEDRO,
    authorized_by: null,
    device_id: id(900),
    reason_code: null,
    note: null,
    data,
  } as OrderEvent;
}

function order(pays: Payment[], events: OrderEvent[], table: string | null): Order {
  return {
    id: id(5001),
    location_id: LOCATION_ID,
    business_date: '2026-12-26',
    status: 'open',
    opened_by: PEDRO,
    assigned_to: PEDRO,
    table_id: table,
    table_label: table === null ? null : '5',
    payments: pays,
    events,
  } as unknown as Order;
}

const SEAT = move(1, '2026-12-26T20:10:00Z', {
  from_channel: 'takeout',
  to_table_id: MESA,
  to_table_label: '5',
});
const OFF = move(2, '2026-12-26T20:10:00Z', {
  from_table_id: MESA,
  from_table_label: '5',
  to_channel: 'takeout',
});

describe('the drawer reads the table the order had when it was paid (#1693)', () => {
  it('a bar tab seated after its cash tip: the tip stays the drawer’s', () => {
    const tip = cashTip(1, '2026-12-26T20:05:00Z');
    const seated = order([tip], [SEAT], MESA);
    expect(tableWhen(seated, tip.created_at)).toBeNull();
    expect(owedByDrawer(tip, seated)).toBe(false);
  });

  it('a tip rung after the tab was seated is the waiter’s', () => {
    const tip = cashTip(2, '2026-12-26T20:15:00Z');
    expect(owedByDrawer(tip, order([tip], [SEAT], MESA))).toBe(true);
  });

  it('a table taken off with Deshacer keeps the tip rung while it was seated', () => {
    const before = cashTip(3, '2026-12-26T20:05:00Z');
    const after = cashTip(4, '2026-12-26T20:15:00Z');
    const off = order([before, after], [OFF], null);
    expect(tableWhen(off, before.created_at)).toBe(MESA);
    expect(owedByDrawer(before, off)).toBe(true);
    expect(owedByDrawer(after, off)).toBe(false);
  });
});
