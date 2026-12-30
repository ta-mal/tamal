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
    expect(claimOrder('ana')).toBe(ORDER);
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
