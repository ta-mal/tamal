import type { Allergen, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { allergyOf } from '../../../local/allergyDocs';
import {
  allergyChoices,
  allergyText,
  checkedAllergies,
  checksAllergy,
  marksReady,
  sameAllergy,
  stillMarking,
  toggleAllergen,
  toggleOther,
} from './allergy';

// #1547: the "Alergia" chips of the note sheet and what the order and Cocina say of them.

const line = (id: string, allergy: OrderLine['allergy']) => ({ id, allergy }) as OrderLine;
const checked = (id: string, at: string, lineIds: string[], by = 'cook'): OrderEvent => ({
  id,
  kind: 'allergy_checked',
  at,
  by,
  device_id: 'd',
  data: { station_id: 's', line_ids: lineIds },
});
/** The tablet's staff list: who holds `pos.kitchen` (the server's permissions). */
const KITCHEN = new Map([
  ['cook', true],
  ['waiter', false],
]);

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
    expect(checkedAllergies({ lines, events }, KITCHEN)).toEqual(
      new Map([
        ['a', '2026-12-16T18:05:00Z'],
        ['b', '2026-12-16T18:07:00Z'],
      ]),
    );
  });

  it('ends the same whatever order the events arrived in', () => {
    const one = checkedAllergies({ lines, events }, KITCHEN);
    const other = checkedAllergies({ lines, events: [...events].reverse() }, KITCHEN);
    expect([...other.entries()].sort()).toEqual([...one.entries()].sort());
  });

  it('counts only a person who holds pos.kitchen (#1571), in any order of arrival', () => {
    // A waiter's (or a modified tablet's) "Revisado" is stored and flagged, never trusted: the
    // earlier one by someone without pos.kitchen does not stand either.
    const mixed = [
      checked('w1', '2026-12-16T18:01:00Z', ['a', 'b'], 'waiter'),
      checked('k1', '2026-12-16T18:06:00Z', ['a'], 'cook'),
      checked('x1', '2026-12-16T18:02:00Z', ['b'], 'someone-unknown'),
    ];
    const one = checkedAllergies({ lines, events: mixed }, KITCHEN);
    expect(one).toEqual(new Map([['a', '2026-12-16T18:06:00Z']]));
    const other = checkedAllergies({ lines, events: [...mixed].reverse() }, KITCHEN);
    expect([...other.entries()]).toEqual([...one.entries()]);
    expect(checkedAllergies({ lines, events: mixed }, new Map())).toEqual(new Map());
  });

  it('skips a "Revisado" the server could not prove, in any order of arrival (#1575)', () => {
    // A modified tablet pushed one in the cook's name with no PIN of hers: the server marked it.
    const forged = { ...checked('f1', '2026-12-16T18:01:00Z', ['a', 'b']), unproven: true };
    const mixed = [forged, checked('k1', '2026-12-16T18:06:00Z', ['a'])];
    const one = checkedAllergies({ lines, events: mixed }, KITCHEN);
    expect(one).toEqual(new Map([['a', '2026-12-16T18:06:00Z']]));
    const other = checkedAllergies({ lines, events: [...mixed].reverse() }, KITCHEN);
    expect([...other.entries()]).toEqual([...one.entries()]);
  });
});

describe('whose "Listo" counts (#1571, #1575)', () => {
  const ready = (by: string, unproven?: boolean): Pick<OrderEvent, 'by' | 'unproven'> =>
    unproven === undefined ? { by } : { by, unproven };

  it('a cook on the list, or one who left it, but nobody listed without pos.kitchen', () => {
    expect(marksReady(ready('cook'), KITCHEN)).toBe(true);
    expect(marksReady(ready('left-in-the-shift'), KITCHEN)).toBe(true);
    expect(marksReady(ready('waiter'), KITCHEN)).toBe(false);
  });

  it('never one the server could not prove, whoever it names', () => {
    expect(marksReady(ready('cook', true), KITCHEN)).toBe(false);
    expect(marksReady(ready('left-in-the-shift', true), KITCHEN)).toBe(false);
    expect(marksReady(ready('cook', false), KITCHEN)).toBe(true);
    expect(checksAllergy(ready('cook', true), KITCHEN)).toBe(false);
  });
});

describe('a dish being marked (#1572)', () => {
  const two = { allergens: ['peanut', 'sesame'] } as never;
  const one = { allergens: ['sesame'] } as never;

  it('waits for "Agregar" with two or more allergens to choose from, or with "Otra"', () => {
    expect(stillMarking(two, { allergens: ['peanut'], other: false })).toBe(true);
    expect(stillMarking(one, { allergens: [], other: true })).toBe(true);
    expect(stillMarking(one, { allergens: ['sesame'], other: true })).toBe(true);
    expect(stillMarking({ allergens: [] } as never, { allergens: [], other: true })).toBe(true);
  });

  it('lets a tap add a dish with one allergen marked, or none', () => {
    expect(stillMarking(one, { allergens: ['sesame'], other: false })).toBe(false);
    expect(stillMarking(two, null)).toBe(false);
    expect(stillMarking(one, null)).toBe(false);
  });
});
