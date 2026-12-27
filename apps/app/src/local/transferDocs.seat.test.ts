import { describe, expect, it } from 'vitest';
import { AGUA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError, sendLines } from './orderDocs';
import { addPayment } from './paymentDocs';
import { leaveTable, moveTable } from './transferDocs';

/**
 * #1693: a bar tab (an order with no table) moves to a free table as any table moves: its table
 * fact with its own clock, its channel to "dine_in" with its own clock, one `table_changed`, and
 * everything else of the order as it was. "Deshacer" takes it back off the table.
 */

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-26T20:00:00Z');
const by = (staff: number, offset = 0): Actor => ({
  by: id(staff),
  deviceId: id(900),
  now: T + offset,
});
const MESA_5 = { id: id(405), label: '5' };

/** "Don Memo" at the bar: two dishes sent, one paid in cash. */
function barTab() {
  let order = openOrder(
    { location: LOCATION, folio: 'A-0042', table: null, channel: 'takeout', name: 'Don Memo' },
    by(300),
  );
  order = addLine(order, { item: PASTOR, qty: 2 }, by(300, 10));
  order = addLine(order, { item: AGUA, qty: 1 }, by(300, 20));
  order = sendLines(
    order,
    (order.lines ?? []).map((line) => line.id),
    null,
    by(300, 30),
  );
  return addPayment(
    order,
    { checkId: order.checks[0]?.id ?? '', method: 'cash', amount: 2000, tip: 0, tendered: 2000 },
    by(300, 40),
    id(800),
  );
}

describe('moving a bar tab to a free table (#1693)', () => {
  it('sets the table and the channel, each with its own clock, and writes table_changed', () => {
    const before = barTab();
    const after = moveTable(before, MESA_5, by(301, 1000));
    expect(after.table_id).toBe(MESA_5.id);
    expect(after.table_label).toBe('5');
    expect(after.channel).toBe('dine_in');
    expect(after.changed_at?.table).toBe('2026-12-26T20:00:01.000Z');
    expect(after.changed_at?.channel).toBe('2026-12-26T20:00:01.000Z');
    expect(after.events?.at(-1)).toMatchObject({
      kind: 'table_changed',
      by: id(301),
      data: { from_channel: 'takeout', to_table_id: MESA_5.id, to_table_label: '5' },
    });
    expect(after.events?.at(-1)?.data).not.toHaveProperty('from_table_id');
  });

  it('keeps its dishes, payments, name, waiter, history and totals', () => {
    const before = barTab();
    const after = moveTable(before, MESA_5, by(301, 1000));
    expect(after.lines).toEqual(before.lines);
    expect(after.payments).toEqual(before.payments);
    expect(after.checks.map((c) => c.totals)).toEqual(before.checks.map((c) => c.totals));
    expect(after.totals).toEqual(before.totals);
    expect(after.name).toBe('Don Memo');
    expect(after.assigned_to).toBe(before.assigned_to);
    expect(after.folio).toBe(before.folio);
    expect(after.events?.slice(0, -1)).toEqual(before.events);
  });

  it('every move to a table writes "dine_in" with a new channel clock (skeptic round 1)', () => {
    const order = openOrder(
      { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
      by(300),
    );
    const after = moveTable(order, MESA_5, by(300, 1000));
    expect(after.channel).toBe('dine_in');
    expect(after.changed_at?.channel).toBe('2026-12-26T20:00:01.000Z');
    expect(after.events?.at(-1)?.data).not.toHaveProperty('from_channel');
    // Tablet A seats the tab at 1 s and takes it back at 3 s; tablet B saw the seat only and
    // moves it to Mesa 6 at 4 s: B's channel clock is later than A's "takeout", so the merge
    // ends on Mesa 6 eating in, not "takeout" on a table.
    const seated = moveTable(barTab(), MESA_5, by(301, 1000));
    const back = leaveTable(seated, 'takeout', by(301, 3000));
    const elsewhere = moveTable(seated, { id: id(406), label: '6' }, by(302, 4000));
    expect(elsewhere.channel).toBe('dine_in');
    expect(Date.parse(elsewhere.changed_at?.channel ?? '')).toBeGreaterThan(
      Date.parse(back.changed_at?.channel ?? ''),
    );
  });
});

describe('"Deshacer" of a bar tab moved to a table (#1693)', () => {
  it('takes it off the table, gives its channel back, new clocks, and keeps the rest', () => {
    const moved = moveTable(barTab(), MESA_5, by(301, 1000));
    const back = leaveTable(moved, 'takeout', by(301, 3000));
    expect(back.table_id).toBeNull();
    expect(back.table_label).toBeNull();
    expect(back.channel).toBe('takeout');
    expect(back.changed_at?.table).toBe('2026-12-26T20:00:03.000Z');
    expect(back.changed_at?.channel).toBe('2026-12-26T20:00:03.000Z');
    expect(back.events?.at(-1)).toMatchObject({
      kind: 'table_changed',
      data: { from_table_id: MESA_5.id, from_table_label: '5', to_channel: 'takeout' },
    });
    expect(back.events?.at(-1)?.data).not.toHaveProperty('to_table_id');
    expect(back.name).toBe('Don Memo');
    expect(back.lines).toEqual(moved.lines);
    expect(back.payments).toEqual(moved.payments);
  });

  it('is at least 1 ms after the clocks it replaces', () => {
    const moved = moveTable(barTab(), MESA_5, by(301, 5000));
    const back = leaveTable(moved, 'takeout', by(301, 1000));
    expect(Date.parse(back.changed_at?.table ?? '')).toBe(
      Date.parse(moved.changed_at?.table ?? '') + 1,
    );
    expect(Date.parse(back.changed_at?.channel ?? '')).toBe(
      Date.parse(moved.changed_at?.channel ?? '') + 1,
    );
  });

  it('refuses an order with no table and a closed one', () => {
    const tab = barTab();
    const moved = moveTable(tab, MESA_5, by(301, 1000));
    expect(() => leaveTable(tab, 'takeout', by(301, 2000))).toThrow(PosError);
    expect(() => leaveTable({ ...moved, status: 'closed' }, 'takeout', by(301, 2000))).toThrow(
      PosError,
    );
  });

  it('an order of "Sin mesa" (dine_in, no table) goes back with its channel clock as it was', () => {
    const order = {
      ...openOrder({ location: LOCATION, folio: 'A-0043', table: null }, by(300)),
      channel: 'dine_in' as const,
    };
    const moved = moveTable(order, MESA_5, by(301, 1000));
    const back = leaveTable(moved, 'dine_in', by(301, 2000));
    expect(back.table_id).toBeNull();
    expect(back.channel).toBe('dine_in');
    expect(back.changed_at?.channel).toBe(moved.changed_at?.channel);
  });
});
