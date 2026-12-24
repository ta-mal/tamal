import { describe, expect, it } from 'vitest';
import type { ImportCheck, ImportProblem } from '@tamal/api-client';
import { byRow, draftOf, fresh, keyOf, marked, typedNumber } from './importRows';

const problem = (more: Partial<ImportProblem>): ImportProblem => ({
  sheet: 'ingredients',
  row: 2,
  field: 'unit',
  code: 'unknown_unit',
  message_es: 'No.',
  ...more,
});
const check = (more: Partial<ImportCheck>): ImportCheck => ({
  draft: {
    ingredients: [
      { row: 2, name: 'Epazote' },
      { row: 3, name: 'Comino' },
    ],
    recipes: [],
  },
  problems: [],
  existing: [],
  new_ingredients: 0,
  changed_ingredients: 0,
  recipes: 0,
  ...more,
});

describe('the rows of an import', () => {
  it('sends every row but the ones left out, each to its sheet', () => {
    const rows = fresh(
      check({ draft: { ingredients: [{ row: 2, name: 'A' }], recipes: [{ row: 2, dish: 'B' }] } }),
    );
    expect(draftOf(rows)).toEqual({
      ingredients: [{ row: 2, name: 'A' }],
      recipes: [{ row: 2, dish: 'B' }],
    });
    expect(draftOf(rows.map((r) => ({ ...r, out: r.sheet === 'ingredients' })))).toEqual({
      ingredients: [],
      recipes: [{ row: 2, dish: 'B' }],
    });
  });

  it('keeps a field in sight once it was wrong, also after it is right', () => {
    const wrong = marked(fresh(check({})), check({ problems: [problem({})] }));
    expect(wrong.map((r) => r.fields)).toEqual([['unit'], []]);
    const then = marked(wrong, check({ problems: [problem({ field: 'cost' })] }));
    expect(then[0]?.fields).toEqual(['unit', 'cost']);
    expect(marked(then, check({}))[0]?.fields).toEqual(['unit', 'cost']);
  });

  it('offers only to leave out what no field can correct', () => {
    const problems = [problem({ field: 'name', code: 'repeated' })];
    expect(marked(fresh(check({})), check({ problems }))[0]?.fields).toEqual(['out']);
  });

  it('gives a row the problems of its own sheet', () => {
    const now = check({
      draft: { ingredients: [{ row: 2 }], recipes: [{ row: 2 }] },
      problems: [problem({}), problem({ sheet: 'recipes', field: 'dish' })],
    });
    expect(
      fresh(now).map((r) =>
        byRow(now)
          .get(keyOf(r.sheet, r.data.row))
          ?.map((p) => p.field),
      ),
    ).toEqual([['unit'], ['dish']]);
  });

  it('shows a number to correct, and nothing for what is not one', () => {
    expect(['$1,500', '12,5', '90%', '.', 'dos', '-1', ''].map(typedNumber)).toEqual([
      ...['1500', '12,5', '90', '.'],
      ...['', '', ''],
    ]);
  });
});
