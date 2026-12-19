import { describe, expect, it } from 'vitest';
import { moreGuests } from './GuestChips';
import { heldGuestsToSave } from './useGuests';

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

describe('moreGuests (#1134)', () => {
  it('counts one more from 7, and stops at 99', () => {
    expect(moreGuests(null)).toBe(7);
    expect(moreGuests(3)).toBe(7);
    expect(moreGuests(6)).toBe(7);
    expect(moreGuests(7)).toBe(8);
    expect(moreGuests(99)).toBe(99);
  });
});
