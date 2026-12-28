import type { LineAllergy, MenuItem, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { replacementOf, sentReplacement } from './swap';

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

// #1903 round 1: what the new dish is added with, the sheet's path included.
describe('the dish that replaces a sent one (#1903)', () => {
  const tinga = { id: 'tinga', name: 'Tinga' } as unknown as MenuItem;
  const byWeight = { id: 'cecina', name: 'Cecina', sold_by_weight: true } as unknown as MenuItem;
  const allergy = { allergens: ['cacahuate'] } as unknown as LineAllergy;
  const old = line({ note: 'Sin cebolla', seat: 2, allergy, check_id: 'cuenta-2' });
  const fromSheet = { qty: 1, options: [{ optionId: 'roja' }], note: null, allergy: null, seat: 1 };

  it('the sheet path keeps the count, note, allergy, seat and the check of the old dish', () => {
    expect(sentReplacement(old, tinga, fromSheet)).toEqual({
      qty: 4,
      options: [{ optionId: 'roja' }],
      note: 'Sin cebolla',
      allergy,
      seat: 2,
      checkId: 'cuenta-2',
    });
  });

  it('a note or allergy typed in the sheet wins', () => {
    const nuez = { allergens: ['nuez'] } as unknown as LineAllergy;
    const typed = { ...fromSheet, note: 'Bien dorada', allergy: nuez };
    const input = sentReplacement(old, tinga, typed);
    expect(input.note).toBe('Bien dorada');
    expect(input.allergy).toEqual({ allergens: ['nuez'] });
  });

  it('only the units voided are replaced', () => {
    expect(sentReplacement(old, tinga, { options: [] }, 1).qty).toBe(1);
  });

  it('a weight keeps what the sheet typed', () => {
    const typed = { weightKg: '0.500', options: [], note: null, allergy: null, seat: null };
    const input = sentReplacement(line({ seat: null, check_id: 'cuenta-1' }), byWeight, typed);
    expect(input.qty).toBeUndefined();
    expect(input.weightKg).toBe('0.500');
    expect(input.checkId).toBe('cuenta-1');
  });
});
