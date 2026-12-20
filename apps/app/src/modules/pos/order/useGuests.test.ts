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
});

describe('shownGuests (#1134)', () => {
  const none = { count: 0, value: null };

  it('shows the last tap while the order is not read back with it (the count never dips)', () => {
    // The first dish just made the order (no count yet) while "7+" was held and being saved.
    const order = { guests: null };
    expect(shownGuests({ writing: none, held: 7, order, targetGuests: null })).toBe(7);
    expect(
      shownGuests({ writing: { count: 1, value: 7 }, held: undefined, order, targetGuests: null }),
    ).toBe(7);
    // The waiter taps "+" again: 8 shows at once, though the order still reads 7.
    expect(
      shownGuests({
        writing: { count: 1, value: 8 },
        held: undefined,
        order: { guests: 7 },
        targetGuests: null,
      }),
    ).toBe(8);
  });

  it('shows what the order has once nothing is held or being saved', () => {
    expect(
      shownGuests({ writing: none, held: undefined, order: { guests: 3 }, targetGuests: null }),
    ).toBe(3);
    expect(shownGuests({ writing: none, held: undefined, order: null, targetGuests: 4 })).toBe(4);
    expect(shownGuests({ writing: none, held: null, order: null, targetGuests: 4 })).toBeNull();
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
