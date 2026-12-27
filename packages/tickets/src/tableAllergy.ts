import type { Allergen, LineAllergy, Order, OrderEvent } from '@tamal/api-client';

/**
 * #1775 (proposed, recommended default, waiter loop r39): a guest's allergy marked once for the
 * whole table ("Alergia en la mesa"), and what a dish's red bar says.
 *
 * A table allergy is a `table_allergy` event of the order: `data.allergens` (codes of the fixed
 * list) and its `note` (what "Otra" is, as the waiter typed it). Events are added by id and never
 * rewritten, so the table's allergy is every such event put together, whatever the order they
 * arrive in: nothing un-marks it, and every device ends with the same words. Every one counts,
 * one the server flagged or could not prove included: an allergy mark is only ever more caution.
 * The server reads it the same way (`tamal_pos_core.table_allergy`, vectors
 * `packages/pos-core/tests/vectors/table_allergy.json`).
 *
 * Here (the printing package) because the kitchen paper and the app's screens both read it.
 */

/** The contract's `Allergen` set, in its order: what a list of codes is sorted by. */
const ORDER: readonly Allergen[] = [
  'peanut',
  'tree_nuts',
  'milk',
  'egg',
  'gluten',
  'soy',
  'fish',
  'shellfish',
  'sesame',
  'mustard',
  'celery',
  'sulfites',
];

export interface TableAllergy {
  /** The `table_allergy` events, by (`at`, id): what a "Revisado" names (`table_allergy_ids`). */
  ids: string[];
  /** Codes of the fixed list in its order; a code a newer device wrote after them, as written. */
  allergens: string[];
  /** What "Otra" is, as typed: each comma-separated part once (case aside), first spelling kept. */
  others: string[];
}

/** The comma-separated parts of a typed allergy, trimmed, none empty. */
export const allergyParts = (text: string | null | undefined): string[] =>
  (text ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');

/**
 * A code the list does not have (a newer device's) is kept only when it looks like one (lower
 * case, digits and "_", up to 32) and only the first `UNKNOWN_MAX` of them, so a forged mark cannot
 * flood every dish's bar. The server keeps the same (`tamal_pos_core.table_allergy`).
 */
const CODE = /^[a-z][a-z0-9_]{0,31}$/;
const UNKNOWN_MAX = 4;

const byInstant = (a: OrderEvent, b: OrderEvent): number =>
  Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The table's allergy, or null when nobody marked one. */
// TODO: #1788 cap the typed words across marks, with the server, so forged ones cannot bury the real.
export function tableAllergyOf(order: Pick<Order, 'events'>): TableAllergy | null {
  const events = (order.events ?? []).filter((e) => e.kind === 'table_allergy').sort(byInstant);
  if (events.length === 0) return null;
  const codes = new Set<string>();
  const unknown: string[] = [];
  const others: string[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    const listed: unknown = event.data?.allergens;
    for (const code of Array.isArray(listed) ? (listed as unknown[]) : []) {
      if (typeof code !== 'string' || codes.has(code)) continue;
      if (!(ORDER as readonly string[]).includes(code)) {
        if (!CODE.test(code) || unknown.length >= UNKNOWN_MAX) continue;
        unknown.push(code);
      }
      codes.add(code);
    }
    for (const part of allergyParts(event.note)) {
      const key = part.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      others.push(part);
    }
  }
  return {
    ids: events.map((e) => e.id),
    allergens: [...ORDER.filter((code) => codes.has(code)), ...unknown],
    others,
  };
}

/**
 * The words of a dish's red bar, before the screen or paper puts "ALERGIA: " in front: the
 * allergens of the dish and of its table once each (`names` spells a code; one it does not know
 * is shown as written), then what "Otra" is: the dish's note when it is marked "Otra" (#1547: the
 * note says which), then the table's typed ones. `noteShown` says the dish's note is in the words,
 * so the screen does not repeat it under the bar. "Otra" with no note left reads `otherRead`;
 * a table mark that names nothing reads `unnamed`. Null: no allergy on the dish nor its table.
 */
export function allergyWords(
  line: { allergy?: LineAllergy | null; note?: string | null },
  table: TableAllergy | null,
  spell: {
    names: Partial<Record<string, string>>;
    otherRead: string;
    andOther: (names: string) => string;
    unnamed: string;
  },
): { text: string; noteShown: boolean } | null {
  const own = line.allergy ?? null;
  if (own === null && table === null) return null;
  const codes = new Set<string>([...(own?.allergens ?? []), ...(table?.allergens ?? [])]);
  const sorted = [
    ...ORDER.filter((code) => codes.has(code)),
    ...[...codes].filter((code) => !(ORDER as readonly string[]).includes(code)),
  ];
  // Own keys only: a code such as "constructor" is not a name ("constructor" is shown as written).
  const words = sorted.map((code) => {
    const name = Object.hasOwn(spell.names, code) ? spell.names[code] : undefined;
    return typeof name === 'string' ? name : code;
  });
  const note = line.note?.trim() ?? '';
  // #1547: a dish with neither field set reads as "Otra".
  const otherOwn = own !== null && (own.other === true || (own.allergens ?? []).length === 0);
  const noteShown = otherOwn && note !== '';
  const typed: string[] = [];
  const seen = new Set(words.map((w) => w.toLowerCase()));
  for (const part of [...(noteShown ? [note] : []), ...(table?.others ?? [])]) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    typed.push(part);
  }
  words.push(...typed);
  if (otherOwn && !noteShown) {
    const text = words.length === 0 ? spell.otherRead : spell.andOther(words.join(', '));
    return { text, noteShown };
  }
  if (words.length === 0) words.push(spell.unnamed);
  return { text: words.join(', '), noteShown };
}
