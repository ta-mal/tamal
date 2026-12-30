import { afterEach, describe, expect, it } from 'vitest';
import type { OrderTarget } from '../modules/pos/useOrderActions';
import { claimOrder, dropHeld, heldDestination, holdFor, noteWhere } from './resume';

const ORDER: OrderTarget = { orderId: 'o-1', tableId: 't-1' };

afterEach(() => {
  dropHeld();
  noteWhere({ destination: null, order: null });
});

describe('the place a lock holds (TM-2046)', () => {
  it('gives the place back to the same person only', () => {
    noteWhere({ destination: 'pos.floor', order: ORDER });
    holdFor('ana');
    expect(heldDestination('beto')).toBeNull();
    expect(claimOrder('beto')).toBeNull();
    expect(heldDestination('ana')).toBe('pos.floor');
    expect(claimOrder('ana')).toMatchObject(ORDER);
    // handed over once
    expect(claimOrder('ana')).toBeNull();
  });

  it('forgets everything once another person signs in', () => {
    noteWhere({ destination: 'pos.floor', order: ORDER });
    holdFor('ana');
    dropHeld();
    expect(heldDestination('ana')).toBeNull();
    expect(claimOrder('ana')).toBeNull();
  });
});

// D27: an idle lock brings the same person back to the order they had open, never to a sheet a
// tap opened (Cobrar, Dividir, #2168's reopen-to-charge), which could act on a bill twice.
describe('where an idle lock returns a person (D27, #2168)', () => {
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
