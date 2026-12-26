import type { Allergen, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { allergyOf } from '../../../local/allergyDocs';
import {
  allergyChoices,
  allergyText,
  checkedAllergies,
  sameAllergy,
  toggleAllergen,
  toggleOther,
} from './allergy';

// #1547: the "Alergia" chips of the note sheet and what the order and Cocina say of them.

const line = (id: string, allergy: OrderLine['allergy']) => ({ id, allergy }) as OrderLine;
const checked = (id: string, at: string, lineIds: string[]): OrderEvent => ({
  id,
  kind: 'allergy_checked',
  at,
  by: 'cook',
  device_id: 'd',
  data: { station_id: 's', line_ids: lineIds },
});

describe('the Alergia chips', () => {
  it("offer the dish's own allergens the app knows, in the list's order", () => {
    expect(allergyChoices({ allergens: ['sesame', 'peanut', 'kiwi'] } as never)).toEqual([
      'peanut',
      'sesame',
    ]);
    expect(allergyChoices({ allergens: [] } as never)).toEqual([]);
  });

  it('toggle an allergen or "Otra", and none left is no allergy', () => {
    const one = toggleAllergen(null, 'sesame');
    expect(one).toEqual({ allergens: ['sesame'], other: false });
    const two = toggleAllergen(one, 'peanut');
    expect(two).toEqual({ allergens: ['peanut', 'sesame'], other: false });
    const withOther = toggleOther(two);
    expect(withOther).toEqual({ allergens: ['peanut', 'sesame'], other: true });
    expect(toggleOther(toggleOther(null))).toBeNull();
    expect(toggleAllergen(toggleAllergen(two, 'peanut'), 'sesame')).toBeNull();
  });

  it('read in Spanish on the order and on Cocina', () => {
    expect(allergyText({ allergens: ['peanut', 'sesame'], other: false })).toBe(
      'Cacahuate, Ajonjolí',
    );
    expect(allergyText({ allergens: ['milk'], other: true })).toBe('Leche y otra (ver nota)');
    expect(allergyText({ allergens: [], other: true })).toBe('Otra (ver nota)');
    expect(allergyText({})).toBe('Otra (ver nota)');
  });

  it('compare by what they say, not by how they are written', () => {
    expect(sameAllergy(null, undefined)).toBe(true);
    expect(sameAllergy({ allergens: ['peanut'] }, { allergens: ['peanut'], other: false })).toBe(
      true,
    );
    expect(sameAllergy({ allergens: ['peanut'] }, null)).toBe(false);
    expect(sameAllergy({ allergens: ['peanut'] }, { allergens: ['peanut'], other: true })).toBe(
      false,
    );
  });

  it('keep an allergen a newer device wrote, so copying the line never drops it', () => {
    const newer = ['lupin', 'peanut', 'lupin'] as unknown as Allergen[];
    expect(allergyOf({ allergens: newer, other: false })).toEqual({
      allergens: ['peanut', 'lupin'],
      other: false,
    });
    expect(allergyOf({ allergens: ['lupin'] as unknown as Allergen[] })).not.toBeNull();
    expect(sameAllergy({ allergens: ['lupin'] as unknown as Allergen[] }, null)).toBe(false);
    expect(allergyText({ allergens: ['lupin'] as unknown as Allergen[] })).toBe('lupin');
  });
});

describe('"Revisado por cocina"', () => {
  const lines = [line('a', { allergens: ['peanut'] }), line('b', { other: true }), line('c', null)];
  const events = [
    checked('e2', '2026-12-16T18:07:00Z', ['a', 'b']),
    checked('e1', '2026-12-16T18:05:00Z', ['a', 'c']),
  ];

  it('marks a dish with an allergy that some allergy_checked names; the earliest stands', () => {
    expect(checkedAllergies({ lines, events })).toEqual(
      new Map([
        ['a', '2026-12-16T18:05:00Z'],
        ['b', '2026-12-16T18:07:00Z'],
      ]),
    );
  });

  it('ends the same whatever order the events arrived in', () => {
    const one = checkedAllergies({ lines, events });
    const other = checkedAllergies({ lines, events: [...events].reverse() });
    expect([...other.entries()].sort()).toEqual([...one.entries()].sort());
  });
});
