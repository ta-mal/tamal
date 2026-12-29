import type { MenuItem } from '@tamal/api-client';

/**
 * #2078: a dish rung from its tile's required choice ("face" sheet) joins the identical unsent
 * line (same dish, options, note, seat or check), like the plain tile and the line's `+`. Sent
 * lines never join (the store only looks at unsent ones). A weight or an open price is a line of
 * its own, and the extras and note sheets keep their own row for "Otro extra".
 */
export function sheetAddMerges(
  item: Pick<MenuItem, 'sold_by_weight' | 'open_price'>,
  mode: 'face' | 'extras' | 'note' | undefined,
): boolean {
  return mode === 'face' && item.sold_by_weight !== true && item.open_price !== true;
}
