import type {
  ImportCheck,
  ImportDraft,
  ImportProblem,
  ImportSheet,
  IngredientImportRow,
  RecipeImportRow,
} from '@tamal/api-client';
import { plainNumber } from './rules';

/** What is wrong is for the server to say (`/import/check`): here, only what the window shows. */

export type Field = Exclude<
  keyof IngredientImportRow | keyof RecipeImportRow,
  'row' | 'use_file_cost'
>;

/** A row of either sheet, as it was read or corrected. */
export interface Row {
  sheet: ImportSheet;
  data: IngredientImportRow & RecipeImportRow;
  /** Left out of the import; it can come back. */
  out: boolean;
  /** What was wrong at some point: it stays in sight after it is corrected. `out`: no field
   * corrects it. */
  fields: (Field | 'out')[];
}

export const keyOf = (sheet: ImportSheet, row: number): string => `${sheet}-${String(row)}`;

/** What is wrong, by row. */
export function byRow(check: ImportCheck): Map<string, ImportProblem[]> {
  const out = new Map<string, ImportProblem[]>();
  for (const p of check.problems) {
    const key = keyOf(p.sheet, p.row);
    out.set(key, [...(out.get(key) ?? []), p]);
  }
  return out;
}

/** The rows of a file just read. */
export function fresh(check: ImportCheck): Row[] {
  const row = (sheet: ImportSheet) => (data: Row['data']) => ({
    sheet,
    data,
    out: false,
    fields: [],
  });
  return [
    ...(check.draft.ingredients ?? []).map(row('ingredients')),
    ...(check.draft.recipes ?? []).map(row('recipes')),
  ];
}

/** What to check or save: the rows that were not left out. */
export function draftOf(rows: readonly Row[]): ImportDraft {
  const of = (sheet: ImportSheet) =>
    rows.filter((r) => r.sheet === sheet && !r.out).map((r) => r.data);
  return { ingredients: of('ingredients'), recipes: of('recipes') };
}

/** The rows with the fields the last check found wrong. */
export function marked(rows: readonly Row[], check: ImportCheck): Row[] {
  const wrong = byRow(check);
  return rows.map((r) => {
    const now = (wrong.get(keyOf(r.sheet, r.data.row)) ?? []).map((p) =>
      p.code === 'repeated' ? 'out' : (p.field as Field),
    );
    return now.every((f) => r.fields.includes(f))
      ? r
      : { ...r, fields: [...new Set([...r.fields, ...now])] };
  });
}

/** What a number field starts with: what the file says, or nothing when it is not a number. */
export function typedNumber(text: string): string {
  const plain = plainNumber(text.replace(/[$\s]/g, ''));
  return /^\d*\.?\d*$/.test(plain) ? plain : '';
}
