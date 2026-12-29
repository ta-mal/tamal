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

const codesOf = (event: OrderEvent): string[] => {
  const listed: unknown = event.data?.allergens;
  return Array.isArray(listed)
    ? (listed as unknown[]).filter((c): c is string => typeof c === 'string')
    : [];
};

/** Codes of the fixed list in its order, then up to `UNKNOWN_MAX` codes that look like one. */
function sortedCodes(codes: readonly string[]): string[] {
  const kept = new Set<string>();
  const unknown: string[] = [];
  for (const code of codes) {
    if (kept.has(code)) continue;
    if (!(ORDER as readonly string[]).includes(code)) {
      if (!CODE.test(code) || unknown.length >= UNKNOWN_MAX) continue;
      unknown.push(code);
    }
    kept.add(code);
  }
  return [...ORDER.filter((code) => kept.has(code)), ...unknown];
}

const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Clear {
  event: OrderEvent;
  /** The marks it names, lower case (an id in capitals is the same id; no hyphens is none). */
  marks: Set<string>;
  codes: Set<string>;
  /** The typed words it takes off, lower case. */
  words: Set<string>;
}

/**
 * TM-2089: the order's `table_allergy_cleared` events that count, by (`at`, id): every one the
 * server did not mark, and a marked one a manager's unmarked `event_vouched` names (#1580). A clear
 * this tablet made and the server has not answered yet carries no mark and counts: a clear after
 * Enviar was made with a manager's PIN checked here.
 */
function countedClears(order: Pick<Order, 'events'>): Clear[] {
  const events = order.events ?? [];
  const vouched = new Set<string>();
  for (const event of events) {
    if (event.kind !== 'event_vouched' || event.unproven === true) continue;
    const named: unknown = event.data?.event_id;
    if (typeof named === 'string') vouched.add(named);
  }
  return events
    .filter(
      (e) => e.kind === 'table_allergy_cleared' && (e.unproven !== true || vouched.has(e.id)),
    )
    .sort(byInstant)
    .map((event) => {
      const raw: unknown = event.data?.event_ids;
      const marks = new Set(
        (Array.isArray(raw) ? (raw as unknown[]) : [])
          .filter((x): x is string => typeof x === 'string' && CANONICAL.test(x))
          .map((x) => x.toLowerCase()),
      );
      const words = new Set(allergyParts(event.note).map((p) => p.toLowerCase()));
      return { event, marks, codes: new Set(codesOf(event)), words };
    });
}

/**
 * The table's allergy, or null when nobody marked one (or every mark was taken off).
 *
 * TM-2089 (proposed, recommended default, waiter loop r111): an allergen or word of a mark stops
 * showing once a counted `table_allergy_cleared` names both the mark (`data.event_ids`) and it
 * (`data.allergens`, its note's words). A mark it does not name, on any tablet, earlier or later,
 * still shows. The server reads it the same way (vectors "cleared").
 */
// TODO: #1788 cap the typed words across marks, with the server, so forged ones cannot bury the real.
export function tableAllergyOf(order: Pick<Order, 'events'>): TableAllergy | null {
  const events = (order.events ?? []).filter((e) => e.kind === 'table_allergy').sort(byInstant);
  if (events.length === 0) return null;
  const clears = countedClears(order);
  const ids: string[] = [];
  const codes: string[] = [];
  const others: string[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    const named = clears.filter((c) => c.marks.has(event.id.toLowerCase()));
    const listed = codesOf(event);
    const typed = allergyParts(event.note);
    const own = listed.filter((code) => !named.some((c) => c.codes.has(code)));
    const words = typed.filter((p) => !named.some((c) => c.words.has(p.toLowerCase())));
    // A mark that names nothing still raises the alarm until a counted clear names it.
    const blank = listed.length === 0 && typed.length === 0;
    if (own.length === 0 && words.length === 0 && !(blank && named.length === 0)) continue;
    ids.push(event.id);
    codes.push(...own);
    for (const part of words) {
      const key = part.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      others.push(part);
    }
  }
  if (ids.length === 0) return null;
  return { ids, allergens: sortedCodes(codes), others };
}

/** TM-2089: what the kitchen is told was taken off the table's allergy ("CORRECCIÓN"). */
export interface TableAllergyCorrections {
  /** Codes of the fixed list in its order, then a code a newer device wrote, as written. */
  allergens: string[];
  /** Typed words, once each case aside, as the first clear that took them off wrote them. */
  others: string[];
}

/**
 * TM-2089: each allergen or word a counted clear with a manager behind it (its `authorized_by`,
 * or a vouch of one the server marked) took off a mark it names, and that no mark still shows.
 * A waiter's own clear before Enviar is no correction: no dish went out with the allergy. The
 * server reads it the same way (`tamal_pos_core.table_allergy_corrections`).
 */
export function tableAllergyCorrectionsOf(order: Pick<Order, 'events'>): TableAllergyCorrections {
  const marks = new Map<string, OrderEvent>();
  for (const e of order.events ?? []) {
    if (e.kind === 'table_allergy') marks.set(e.id.toLowerCase(), e);
  }
  const table = tableAllergyOf(order);
  const shownCodes = new Set(table?.allergens ?? []);
  const shownWords = new Set((table?.others ?? []).map((w) => w.toLowerCase()));
  const codes: string[] = [];
  const others: string[] = [];
  const seen = new Set<string>();
  for (const clear of countedClears(order)) {
    const { event } = clear;
    const correction =
      (event.authorized_by !== undefined && event.authorized_by !== null) ||
      event.unproven === true;
    if (!correction) continue;
    const carried = [...clear.marks]
      .map((id) => marks.get(id))
      .filter((m): m is OrderEvent => m !== undefined);
    const carriedCodes = new Set(carried.flatMap(codesOf));
    const carriedWords = new Set(
      carried.flatMap((m) => allergyParts(m.note)).map((p) => p.toLowerCase()),
    );
    codes.push(...codesOf(event).filter((c) => carriedCodes.has(c) && !shownCodes.has(c)));
    for (const part of allergyParts(event.note)) {
      const key = part.toLowerCase();
      if (!carriedWords.has(key) || shownWords.has(key) || seen.has(key)) continue;
      seen.add(key);
      others.push(part);
    }
  }
  return { allergens: sortedCodes(codes), others };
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
