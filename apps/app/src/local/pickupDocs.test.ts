import { describe, expect, it } from 'vitest';
import { PASTOR, id, LOCATION_ID } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError } from './orderDocs';
import { recordKitchenFired, setPickup } from './pickupDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const by = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function takeout() {
  const open = openOrder(
    { location: LOCATION, folio: 'A-0001', table: null, channel: 'takeout' },
    by(),
  );
  return addLine(open, { item: PASTOR, qty: 2 }, by(10));
}

describe('setPickup (#1649)', () => {
  it('writes the time, its own clock, clears the server reading, and adds no event', () => {
    const open = { ...takeout(), pickup_due_at: '2026-12-13T18:40:00Z' };
    const at = '2026-12-13T18:40:00.000Z';
    const after = setPickup(open, at, by(2000));
    expect(after.pickup_at).toBe(at);
    expect(after.pickup_due_at).toBeNull();
    expect(after.changed_at?.pickup).toBe('2026-12-13T18:00:02.000Z');
    expect(after.events ?? []).toHaveLength((open.events ?? []).length);
  });

  it('null goes back to "Ahora"; the same time changes nothing', () => {
    const set = setPickup(takeout(), '2026-12-13T18:40:00.000Z', by(2000));
    expect(setPickup(set, '2026-12-13T18:40:00.000Z', by(3000))).toBe(set);
    const now = setPickup(set, null, by(3000));
    expect(now.pickup_at).toBeNull();
    expect(now.changed_at?.pickup).toBe('2026-12-13T18:00:03.000Z');
  });

  it('is 1 ms after a later clock, and refuses a closed or table order', () => {
    const set = setPickup(takeout(), '2026-12-13T18:40:00.000Z', by(5000));
    const back = setPickup(set, '2026-12-13T18:50:00.000Z', by(1000));
    expect(Date.parse(back.changed_at?.pickup ?? '')).toBe(
      Date.parse(set.changed_at?.pickup ?? '') + 1,
    );
    expect(() => setPickup({ ...takeout(), status: 'closed' }, null, by(1))).toThrow(PosError);
    expect(() =>
      setPickup({ ...takeout(), table_id: id(401) }, '2026-12-13T19:00:00Z', by(1)),
    ).toThrow(PosError);
    expect(() => setPickup(takeout(), 'not a time', by(1))).toThrow(PosError);
  });
});

describe('recordKitchenFired (#1649)', () => {
  it('adds one kitchen_fired event, and a second tap adds none', () => {
    const open = setPickup(takeout(), '2026-12-13T18:40:00.000Z', by(1000));
    const fired = recordKitchenFired(open, by(2000));
    const events = (fired.events ?? []).filter((event) => event.kind === 'kitchen_fired');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ by: id(300), device_id: id(900), data: {} });
    expect(recordKitchenFired(fired, by(3000))).toBe(fired);
  });
});
