import type { MenuItem, OrderLine } from '@tamal/api-client';
import type { GroupRule } from './modifiers';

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
