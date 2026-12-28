import type { OrderLine } from '@tamal/api-client';

/**
 * #1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): whether a changed
 * version of a line charges what the line charged, so the change may be made in place on a line
 * with a discount or courtesy (`replaceLine`, contract v0.198.0 `changed_at.note`). Only the
 * kitchen's words and the line's place change: the note, the allergy marks, the seat (and so its
 * check), an option that costs nothing. The same dish, count or kilos, price, IVA and the options
 * that cost something (same option, amount and times) are the price; a line a manager allowed
 * under the floor (`price_approval`) is left as before #1838 (take the discount off first). The
 * server never takes a priced option changed in place (`tamal_pos_core.kitchen_words`). Cases in
 * `discountCarry.vectors.json`.
 */
export function keepsPrice(before: OrderLine, after: OrderLine): boolean {
  return (
    before.menu_item_id.toLowerCase() === after.menu_item_id.toLowerCase() &&
    (before.sold_by_weight ?? false) === (after.sold_by_weight ?? false) &&
    Number(before.qty) === Number(after.qty) &&
    before.price === after.price &&
    Number(before.tax_rate) === Number(after.tax_rate) &&
    before.price_approval == null &&
    after.price_approval == null &&
    pricedOptions(before) === pricedOptions(after)
  );
}

/** The options that cost something, in one order: option, amount and how many times. */
function pricedOptions(line: OrderLine): string {
  return (line.modifiers ?? [])
    .filter((m) => (m.price_delta ?? 0) !== 0)
    .map((m) => `${m.option_id.toLowerCase()}|${m.price_delta ?? 0}|${m.qty ?? 1}`)
    .sort()
    .join(',');
}
