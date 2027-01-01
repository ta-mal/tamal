import type { Allergen, Order } from '@tamal/api-client';
import { allergyParts, tableAllergyOf } from '@tamal/tickets';
import { ALLERGENS } from './allergyDocs';
import { type Actor, eventOf, instantOf, saved } from './orderDocs';

/**
 * #1775 (proposed, recommended default, waiter loop r39): "Alergia en la mesa". A mark is a
 * `table_allergy` event (`data.allergens`, `note`: what "Otra" is), added by id like any fact:
 * nothing rewrites or takes one off, so every device ends with every mark. The reading of the
 * marks is `tableAllergyOf` (`@tamal/tickets`), the same as the server's.
 */

/** The longest typed allergy a mark keeps (a line's note is 80; a joined bill's marks may add). */
export const TABLE_ALLERGY_NOTE_MAX = 500;

export interface TableAllergyInput {
  allergens: readonly Allergen[];
  /** What "Otra" is, as typed ("Fresa, mango"); empty or null: none. */
  other: string | null;
}

/**
 * Adds one mark. Allergens once each in the list's order, the typed words trimmed. A mark that
 * would add nothing the table does not already have is not added (the order comes back as it
 * was), so a second tap on "Marcar" writes nothing twice. A mark naming nothing at all is refused
 * by the caller before it gets here (the sheet's button waits for a chip or a word).
 */
export function recordTableAllergy(order: Order, input: TableAllergyInput, actor: Actor): Order {
  const allergens = ALLERGENS.filter((a) => input.allergens.includes(a));
  const parts = allergyParts(input.other);
  const table = tableAllergyOf(order);
  const known = new Set((table?.others ?? []).map((p) => p.toLowerCase()));
  const newCodes = allergens.filter((a) => !(table?.allergens ?? []).includes(a));
  const newParts = parts.filter((p) => !known.has(p.toLowerCase()));
  if (table !== null && newCodes.length === 0 && newParts.length === 0) return order;
  const at = instantOf(actor.now);
  const note = parts.join(', ').slice(0, TABLE_ALLERGY_NOTE_MAX);
  return saved(order, at, {}, [
    { ...eventOf('table_allergy', actor, at, { allergens }), note: note === '' ? null : note },
  ]);
}

/** TM-2089: some dish of the order reached a station (a line's `sent_at`, or a `sent` event). */
export function sentToKitchen(order: Pick<Order, 'lines' | 'events'>): boolean {
  return (
    (order.lines ?? []).some((l) => l.sent_at != null) ||
    (order.events ?? []).some((e) => e.kind === 'sent')
  );
}

/** TM-2089: before any dish was sent a waiter takes a mark off alone; after, a manager must. */
export function mayClearWithoutManager(order: Pick<Order, 'lines' | 'events'>): boolean {
  return !sentToKitchen(order);
}

export interface TableAllergyClearInput {
  /** Codes (or a newer device's code, as written) to take off. */
  allergens: readonly string[];
  /** Typed words to take off. */
  others: readonly string[];
}

/** A manager's allowance of a clear: their id, the proof for `eventId` and the actor's instant. */
export interface TableAllergyClearApproval {
  id: string;
  proof: string;
  eventId: string;
}

/**
 * TM-2089 (proposed, recommended default, waiter loop r111): "Quitar" on a chip of the table's
 * allergy. Adds ONE `table_allergy_cleared` naming every mark that stands, what it takes off
 * (only what the table shows now) and the order's cycle (a manager's proof signs it). After a
 * send `approval` is the manager's `authorized_by` and proof. Nothing of it marked: the order
 * comes back as it was.
 */
export function recordTableAllergyClear(
  order: Order,
  input: TableAllergyClearInput,
  actor: Actor,
  approval?: TableAllergyClearApproval,
): Order {
  const table = tableAllergyOf(order);
  if (table === null) return order;
  const allergens = table.allergens.filter((code) => input.allergens.includes(code));
  const shown = new Map(table.others.map((w) => [w.toLowerCase(), w] as const));
  const words: string[] = [];
  for (const word of input.others.flatMap((w) => allergyParts(w))) {
    if (shown.has(word.toLowerCase()) && !words.includes(word)) words.push(word);
  }
  if (allergens.length === 0 && words.length === 0) return order;
  const at = instantOf(actor.now);
  const base = eventOf('table_allergy_cleared', actor, at, {
    event_ids: [...table.ids],
    allergens,
    cycle: order.reopen_count ?? 0,
  });
  const note = words.join(', ').slice(0, TABLE_ALLERGY_NOTE_MAX);
  return saved(order, at, {}, [
    {
      ...base,
      ...(approval === undefined
        ? {}
        : {
            id: approval.eventId,
            authorized_by: approval.id,
            authorization_proof: approval.proof,
            // A clear after a send takes no effect on this tablet (its Cocina, header or paper)
            // until the server answers: it ignores what a push brings for `unproven` and sets its
            // own mark, and the pull then replaces this copy (a proven clear comes back
            // `unproven: false` and counts). The safe side: the kitchen keeps the allergy meanwhile.
            unproven: true,
          }),
      note: note === '' ? null : note,
    },
  ]);
}

/**
 * #1775: joining a bill into another (a manual join or the tablet's own fold) carries the
 * table allergy of the bill that goes away onto the one that stays: what the one that stays does
 * not say yet, as new marks. Typed words are never cut: they go whole, as many marks as the note's
 * limit needs. Empty: nothing to carry.
 */
export function carriedTableAllergy(
  source: Pick<Order, 'events'>,
  target: Pick<Order, 'events'>,
): { allergens: string[]; note: string | null }[] {
  const from = tableAllergyOf(source);
  if (from === null) return [];
  const into = tableAllergyOf(target);
  const known = new Set((into?.others ?? []).map((p) => p.toLowerCase()));
  const codes = from.allergens.filter((a) => !(into?.allergens ?? []).includes(a));
  const words = from.others.filter((p) => !known.has(p.toLowerCase()));
  // A mark that names nothing still raises the alarm: a bill with no mark gets it too.
  if (codes.length === 0 && words.length === 0) {
    return into === null ? [{ allergens: [], note: null }] : [];
  }
  const notes: string[] = [];
  for (const word of words) {
    const last = notes.length - 1;
    const joined = last < 0 ? word : `${notes[last] ?? ''}, ${word}`;
    if (last >= 0 && joined.length <= TABLE_ALLERGY_NOTE_MAX) notes[last] = joined;
    else notes.push(word);
  }
  if (notes.length === 0) return [{ allergens: codes, note: null }];
  return notes.map((note, i) => ({ allergens: i === 0 ? codes : [], note }));
}
