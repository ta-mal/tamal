import type { LineAllergy, MenuItem, OrderLine } from '@tamal/api-client';
import type { DishInput } from '../../../local/orderStore';
import { wholeQty } from './lines';
import type { GroupRule } from './modifiers';

/**
 * #1903 "Cambiar" on a sent dish that ran out: what the new dish keeps of it (a new unsent line;
 * the sent one is voided by its own rules): its whole count (a weight is 1 of the new dish), its
 * note, allergy mark and seat. The options are `swapOptions`'.
 */
export function replacementOf(line: OrderLine): {
  qty?: number;
  note: string | null;
  allergy: LineAllergy | null;
  seat: number | null;
} {
  const count = line.sold_by_weight === true ? null : wholeQty(line.qty);
  return {
    ...(count === null || count < 1 ? {} : { qty: count }),
    note: line.note ?? null,
    allergy: line.allergy ?? null,
    seat: line.seat ?? null,
  };
}

/** What the new dish is added with: `addDish`'s input apart from the dish. */
export type ReplacementInput = Omit<DishInput, 'menuItemId'>;

/**
 * #1903 "Cambiar" on a sent dish that ran out: the input the new dish is added with, once the old
 * one is voided. `chosen` is what was picked for the new dish (its options; from its sheet when it
 * asks: a required group, a weight, an open price). The old dish's note and allergy mark stay
 * unless the sheet set its own; its seat and its check stay (a split by dish bills the new dish
 * where the old one was, never on the check lit on the strip); a count stays at the units voided
 * (the whole line unless the void took fewer), except for a weight or an open price, which the
 * sheet typed.
 */
export function sentReplacement(
  old: OrderLine,
  item: MenuItem,
  chosen: ReplacementInput,
  voidedUnits?: number,
): ReplacementInput {
  const kept = replacementOf(old);
  const typed = item.sold_by_weight === true || item.open_price === true;
  const units = kept.qty === undefined ? undefined : (voidedUnits ?? kept.qty);
  const qty = typed ? chosen.qty : (units ?? chosen.qty);
  const input: ReplacementInput = {
    ...chosen,
    note: chosen.note != null && chosen.note !== '' ? chosen.note : kept.note,
    allergy: chosen.allergy ?? kept.allergy,
    seat: kept.seat,
    // Only a split by dish reads it (`placeNewDish`); a check no longer open falls back there.
    checkId: old.check_id,
  };
  if (qty === undefined) delete input.qty;
  else input.qty = qty;
  return input;
}

/**
 * #1623 "Cambiar": what a sold-out line carries over to the dish that takes its place. The
 * options of the old line that the new dish also offers stay; when what stays does not satisfy
 * the new dish's rules (a required group left empty, too many taken), or the dish is typed (a
 * weight or an open price), null says the dish's own sheet has to ask.
 */
export function swapOptions(
  line: OrderLine,
  item: MenuItem,
  rules: readonly GroupRule[],
): { optionId: string; qty: number }[] | null {
  if (item.sold_by_weight === true || item.open_price === true) return null;
  const kept: { optionId: string; qty: number }[] = [];
  for (const rule of rules) {
    const offered = new Set(rule.options.map((option) => option.id));
    const mine = (line.modifiers ?? []).filter((modifier) => offered.has(modifier.option_id));
    const taken = mine.reduce((sum, modifier) => sum + (modifier.qty ?? 1), 0);
    if (taken < rule.min || taken > rule.max) return null;
    for (const modifier of mine)
      kept.push({ optionId: modifier.option_id, qty: modifier.qty ?? 1 });
  }
  return kept;
}
