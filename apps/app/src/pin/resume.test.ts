import { afterEach, describe, expect, it } from 'vitest';
import { claimOrder, dropHeld, holdFor, noteWhere } from './resume';

// D27: an idle lock brings the same person back to the order they had open, never to a sheet a
// tap opened (Cobrar, Dividir, #2168's reopen-to-charge), which could act on a bill twice.
describe('where an idle lock returns a person (D27, #2168)', () => {
  afterEach(() => {
    noteWhere({ order: null });
    dropHeld();
  });

  it('keeps the order but not the sheet a tap opened on it', () => {
    noteWhere({
      order: { orderId: 'o-1', tableId: null, pay: true, split: true, reopenToPay: true },
    });
    holdFor('ana');
    const back = claimOrder('ana');
    expect(back?.orderId).toBe('o-1');
    expect(back?.pay).toBe(false);
    expect(back?.split).toBe(false);
    expect(back?.reopenToPay).toBe(false);
  });
});
