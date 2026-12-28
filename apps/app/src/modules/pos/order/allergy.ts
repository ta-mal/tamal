import type { Allergen, LineAllergy, MenuItem, Order, OrderEvent } from '@tamal/api-client';
import { allergyParts, allergyWords, type TableAllergy, tableAllergyOf } from '@tamal/tickets';
import { allergyOf, sameAllergy } from '../../../local/allergyDocs';
import { S } from '../../../strings';
import { allergensOf } from './dishInfo';

/**
 * #1547 (proposed, recommended default): a dish marked "Alergia" (`OrderLine.allergy`, set once
 * with the line like its note) and the kitchen's "Revisado" (an `allergy_checked` event naming
 * the lines, the earliest standing). Pure functions; nothing here reads a clock.
 */

/**
 * #1775 (proposed, recommended default, waiter loop r39): the common allergens in Mexico, offered
 * on every dish whatever its menu lists (a guest's nut allergy is not only for dishes that list
 * nuts): Cacahuate, Nueces, Mariscos, Trigo/gluten, Leche, Huevo, Soya.
 */
export const COMMON_ALLERGENS: readonly Allergen[] = [
  'peanut',
  'tree_nuts',
  'shellfish',
  'gluten',
  'milk',
  'egg',
  'soy',
];

/**
 * The chips the note sheet offers: the dish's own allergens this app knows, in the list's order,
 * then (#1775) the common ones it does not list.
 */
export const allergyChoices = (item: MenuItem): Allergen[] => {
  const own = allergensOf(item);
  return [...own, ...COMMON_ALLERGENS.filter((a) => !own.includes(a))];
};

/**
 * #1572 (proposed, recommended default): the waiter is still marking the guest's allergy, so no
 * single tap adds the dish (not an allergen chip, a required option nor a quick note), only
 * "Agregar". #1775: every dish now offers several chips, so only one allergy adds with a tap: the
 * dish's one allergen of its menu, alone (Nota, then its chip: 2 taps, as before). Anything else
 * marked (a common chip, two allergens, "Otra" or a typed one) waits for "Agregar".
 */
export const stillMarking = (item: MenuItem, allergy: LineAllergy | null): boolean => {
  if (allergy === null) return false;
  const own = allergensOf(item);
  const marked = allergy.allergens ?? [];
  const alone = own.length === 1 && marked.length === 1 && marked[0] === own[0];
  return allergy.other === true || !alone;
};

/**
 * #1775 (proposed, recommended default): what a waiter typed as "Otra" on a dish of this order
 * (its note, but the location's ready-made notes) or on the table's mark, each once: the next
 * dish offers each as a chip (one tap). Newest dishes first, at most `max`.
 */
export function typedAllergies(
  order: Pick<Order, 'lines' | 'events'> | null,
  quickNotes: readonly string[],
  max = 4,
): string[] {
  if (order === null) return [];
  const ready = new Set(quickNotes.map((q) => q.toLowerCase()));
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (part: string) => {
    const key = part.toLowerCase();
    if (seen.has(key) || ready.has(key)) return;
    seen.add(key);
    found.push(part);
  };
  const lines = [...(order.lines ?? [])].filter((l) => l.void == null && l.allergy?.other === true);
  for (const line of lines.reverse()) for (const part of allergyParts(line.note)) add(part);
  for (const part of tableAllergyOf(order)?.others ?? []) add(part);
  return found.slice(0, max);
}

/**
 * #1571: the staff list the server sent this tablet, each person with whether they hold
 * `pos.kitchen` (the server's permissions; nobody on a tablet can change them).
 */
export type KitchenStaff = ReadonlyMap<string, boolean>;

/** A kitchen event as the screens weigh it: its id, its person and the server's `unproven` mark. */
export type KitchenEvent = Pick<OrderEvent, 'by' | 'unproven'> & Partial<Pick<OrderEvent, 'id'>>;

const NONE: ReadonlySet<string> = new Set();

/**
 * #1580 (proposed, recommended default): the events of the order a manager vouched for: what
 * its `event_vouched` events name (`data.event_id`), each one the server did not mark itself (it
 * marks a vouch it could not prove, or whose authorizer lacked `pos.void`). A vouch this tablet
 * made and the server has not answered yet carries no mark and counts: it was made with a
 * manager's PIN checked here.
 */
export function vouchedIds(order: Pick<Order, 'events'>): Set<string> {
  const found = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'event_vouched' || event.unproven === true) continue;
    const named: unknown = event.data?.event_id;
    if (typeof named === 'string') found.add(named);
  }
  return found;
}

/** #1575, #1580: the server proved the event's person, or a manager vouched for the event. */
export const isProven = (event: KitchenEvent, vouched: ReadonlySet<string> = NONE): boolean =>
  event.unproven !== true || (event.id !== undefined && vouched.has(event.id));

/**
 * #1571 (proposed, recommended default): a "Revisado" counts only when its person holds
 * `pos.kitchen` in the staff list. One by anybody else, or by a person the list does not have (a
 * forged id, or a cook who left: the waiter sees the dish unchecked again), syncs and the server stores
 * and flags it, never refusing it; no screen reads the dish as checked. The safe side.
 * #1575 (proposed, recommended default): nor one the server marked `unproven` (no PIN session of
 * its person on the tablet that pushed it: a modified app passing a real cook's id).
 */
export const checksAllergy = (
  event: KitchenEvent,
  kitchen: KitchenStaff,
  vouched: ReadonlySet<string> = NONE,
): boolean => isProven(event, vouched) && kitchen.get(event.by) === true;

/**
 * #1571 (proposed, recommended default): a "Listo" counts unless the staff list shows its person
 * without `pos.kitchen`. A person the list no longer has (a cook who left in the shift) still
 * clears the ticket, so no done ticket comes back on Cocina; a "Listo" is no safety signal.
 * #1575 (proposed, recommended default): never one the server marked `unproven`, so a forged
 * "Listo" takes no ticket (an allergy not yet checked included) off Cocina or the floor. A cook's
 * honest "Listo" was proven when it arrived, so one who left since still counts. An event this
 * tablet made and the server has not answered yet carries no mark and counts.
 * #1580 (proposed, recommended default): a marked one counts again once a manager vouched for it
 * (`vouched`: `vouchedIds` of its order).
 */
export const marksReady = (
  event: KitchenEvent,
  kitchen: KitchenStaff,
  vouched: ReadonlySet<string> = NONE,
): boolean => isProven(event, vouched) && kitchen.get(event.by) !== false;

export { sameAllergy };

/** #1775: a "Revisado"'s `table_allergy_ids` names every mark of the table (ids in any case). */
function seesEveryMark(raw: unknown, table: TableAllergy): boolean {
  if (!Array.isArray(raw)) return false;
  const named = new Set(
    (raw as unknown[])
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.toLowerCase()),
  );
  return table.ids.every((id) => named.has(id.toLowerCase()));
}

const normal = (allergens: readonly Allergen[], other: boolean): LineAllergy | null =>
  allergyOf({ allergens: [...allergens], other });

/** Adds or takes off one allergen; with nothing left the line has no allergy. */
export function toggleAllergen(
  allergy: LineAllergy | null,
  allergen: Allergen,
): LineAllergy | null {
  const given = allergy?.allergens ?? [];
  const next = given.includes(allergen)
    ? given.filter((a) => a !== allergen)
    : [...given, allergen];
  return normal(next, allergy?.other === true);
}

/** "Otra": an allergy the list does not have, written in the note. */
export function toggleOther(allergy: LineAllergy | null): LineAllergy | null {
  return normal(allergy?.allergens ?? [], allergy?.other !== true);
}

/**
 * A dish's allergy with its table's (#1775), in words: "Cacahuate, Ajonjolí", "Fresa" ("Otra"
 * with its note, which then is not repeated: `noteShown`), "Otra (ver nota)" with no note. Null:
 * neither the dish nor its table has one.
 */
export function dishAllergy(
  line: { allergy?: LineAllergy | null; note?: string | null },
  table: TableAllergy | null,
): { text: string; noteShown: boolean } | null {
  return allergyWords(line, table, {
    names: S.pos.dishInfo.allergen,
    otherRead: S.pos.allergy.otherRead,
    andOther: S.pos.allergy.andOther,
    unnamed: S.pos.allergy.unnamed,
  });
}

/** What the order line and the Cocina screen say: "Cacahuate, Ajonjolí", "Otra (ver nota)". */
export function allergyText(allergy: LineAllergy, note: string | null = null): string {
  return dishAllergy({ allergy, note }, null)?.text ?? S.pos.allergy.otherRead;
}

/**
 * Each line with an allergy that some `allergy_checked` event names, with the instant of the
 * earliest one by a person `kitchen` lists with `pos.kitchen` (#1571, `checksAllergy`). Events
 * are added by id and never rewritten, so every device with the same staff list ends the same.
 * #1775: on an order with a table allergy every line has one, and only a "Revisado" whose
 * `table_allergy_ids` holds every mark of the table counts (as `tamal_pos_core.allergy_checked_at`).
 */
export function checkedAllergies(
  order: Pick<Order, 'lines' | 'events'>,
  kitchen: KitchenStaff,
): Map<string, string> {
  const table = tableAllergyOf(order);
  const marked = new Set(
    (order.lines ?? []).filter((l) => table !== null || l.allergy != null).map((l) => l.id),
  );
  const found = new Map<string, string>();
  const vouched = vouchedIds(order);
  for (const event of order.events ?? []) {
    if (event.kind !== 'allergy_checked' || !checksAllergy(event, kitchen, vouched)) continue;
    if (table !== null && !seesEveryMark(event.data?.table_allergy_ids, table)) continue;
    const ids: unknown = event.data?.line_ids;
    if (!Array.isArray(ids)) continue;
    for (const id of ids as unknown[]) {
      if (typeof id !== 'string' || !marked.has(id)) continue;
      const earlier = found.get(id);
      if (earlier === undefined || Date.parse(event.at) < Date.parse(earlier))
        found.set(id, event.at);
    }
  }
  return found;
}
