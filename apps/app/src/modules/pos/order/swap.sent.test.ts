import type { OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { replacementOf } from './swap';

// #1903 "Cambiar" on a sent dish that ran out: the new dish keeps its count, note, allergy, seat.
const line = (extra: Record<string, unknown>): OrderLine =>
  ({ id: 'l', name: 'Pozole', qty: '4', ...extra }) as unknown as OrderLine;

describe('what a sent dish that ran out passes on (#1903)', () => {
  it('keeps the count, note, allergy mark and seat', () => {
    const allergy = { allergens: ['cacahuate'] };
    expect(replacementOf(line({ note: 'Sin cebolla', seat: 2, allergy }))).toEqual({
      qty: 4,
      note: 'Sin cebolla',
      allergy,
      seat: 2,
    });
  });

  it('a weight or an odd count leaves the count to the new dish (1)', () => {
    expect(replacementOf(line({ qty: '0.35', sold_by_weight: true }))).toEqual({
      note: null,
      allergy: null,
      seat: null,
    });
    expect(replacementOf(line({ qty: '2', sold_by_weight: true })).qty).toBeUndefined();
    expect(replacementOf(line({ qty: '1.5' })).qty).toBeUndefined();
  });
});
