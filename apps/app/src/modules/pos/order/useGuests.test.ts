import { describe, expect, it } from 'vitest';
import { moreGuests } from './GuestChips';
import { heldGuestsToSave, shownGuests } from './useGuests';

const open = { status: 'open', table_id: 'T1' } as const;

describe('heldGuestsToSave (#1134)', () => {
  it('saves a count the first dish left without (a tap made while it was being saved)', () => {
    expect(heldGuestsToSave(4, { ...open, guests: null })).toBe(4);
    expect(heldGuestsToSave(4, { ...open, guests: 2 })).toBe(4);
  });

  it('saves a clear (null) when the order already got an older count', () => {
    expect(heldGuestsToSave(null, { ...open, guests: 3 })).toBeNull();
  });

  it('saves nothing when the order already has the count, or cannot take it', () => {
    expect(heldGuestsToSave(4, { ...open, guests: 4 })).toBeUndefined();
    expect(heldGuestsToSave(null, { ...open, guests: null })).toBeUndefined();
    expect(heldGuestsToSave(4, { status: 'closed', table_id: 'T1', guests: null })).toBeUndefined();
    expect(heldGuestsToSave(4, { status: 'open', table_id: null, guests: null })).toBeUndefined();
  });

  it('TM-2147: on an order another tablet made, fills only a count it does not have', () => {
    expect(heldGuestsToSave(4, { ...open, guests: 2 }, true)).toBeUndefined();
    expect(heldGuestsToSave(null, { ...open, guests: 2 }, true)).toBeUndefined();
    expect(heldGuestsToSave(4, { ...open, guests: null }, true)).toBe(4);
  });
});

describe('shownGuests (#1134)', () => {
  const on = (orderId: string | null, value: number | null) => ({ orderId, value });

  it('shows the last tap while the order is not read back with it (the count never dips)', () => {
    // The first dish just made the order (no count yet) while "7+" was held and being saved.
    const order = { id: 'A', guests: null };
    expect(shownGuests({ choice: on(null, 7), saving: 0, order, targetGuests: null })).toBe(7);
    expect(shownGuests({ choice: on('A', 7), saving: 1, order, targetGuests: null })).toBe(7);
    // The waiter taps "+" again: 8 shows at once, though the order still reads 7.
    expect(
      shownGuests({
        choice: on('A', 8),
        saving: 1,
        order: { id: 'A', guests: 7 },
        targetGuests: null,
      }),
    ).toBe(8);
  });

  it('keeps the saved count between the save finishing and the order being read back (#1176)', () => {
    // 7 is saved (clock ...01) but the screen still holds the order from before (clock none): a
    // tap in that gap counted from the old 2 and saved 7 again, so "7+" never became "8+".
    const choice = on('A', 7);
    const stale = { id: 'A', guests: 2, changed_at: {} };
    const settled = { orderId: 'A', clock: '2026-12-19T10:00:00.001Z' };
    const base = { choice, saving: 0, targetGuests: null, settled };
    expect(shownGuests({ ...base, order: stale })).toBe(7);
    // Read back with the count: the order is the truth again (another device may change it).
    const fresh = { id: 'A', guests: 7, changed_at: { guests: '2026-12-19T10:00:00.001Z' } };
    expect(shownGuests({ ...base, order: fresh })).toBe(7);
    const newer = { id: 'A', guests: 3, changed_at: { guests: '2026-12-19T10:00:05.000Z' } };
    expect(shownGuests({ ...base, order: newer })).toBe(3);
    // Another order never shows this order's tap or saved count.
    const other = { id: 'B', guests: 4, changed_at: {} };
    expect(shownGuests({ ...base, order: other })).toBe(4);
    expect(shownGuests({ ...base, saving: 1, order: other })).toBe(4);
  });

  it('shows what the order has once nothing is held or being saved', () => {
    const order = { id: 'A', guests: 3 };
    expect(shownGuests({ choice: undefined, saving: 0, order, targetGuests: null })).toBe(3);
    // A tap whose save failed (or that the order already had): the order is the truth.
    expect(shownGuests({ choice: on('A', 5), saving: 0, order, targetGuests: null })).toBe(3);
    expect(shownGuests({ choice: undefined, saving: 0, order: null, targetGuests: 4 })).toBe(4);
    expect(shownGuests({ choice: on(null, null), saving: 0, order: null, targetGuests: 4 })).toBe(
      null,
    );
  });
});

describe('moreGuests (#1134)', () => {
  it('counts one more from 7, and stops at 99', () => {
    expect(moreGuests(null)).toBe(7);
    expect(moreGuests(3)).toBe(7);
    expect(moreGuests(6)).toBe(7);
    expect(moreGuests(7)).toBe(8);
    expect(moreGuests(99)).toBe(99);
  });
});
