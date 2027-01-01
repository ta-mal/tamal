import type { RepeatResult } from '../../../local/orderRepeat';
import { S } from '../../../strings';

/** What the waiter reads after "Pedir lo mismo": what came back and each dish left out, with why. */
export function sameNotice(result: Pick<RepeatResult, 'pieces' | 'skipped'>): string {
  const T = S.pos.same;
  const left = result.skipped.map((each) => `${each.name} (${T.why[each.why]})`).join(', ');
  // Nothing came back: one sentence ("No se copió nada: Pozole (agotado)."), never the same words twice.
  if (result.pieces === 0) return `${left === '' ? T.nothing : T.nothingBecause(left)}.`;
  return `${left === '' ? T.copied(result.pieces) : `${T.copied(result.pieces)}. ${T.notCopied(left)}`}.`;
}

/**
 * The sheet's one step after a table is tapped: copy the bill there. Resolves where the screen
 * goes (the new order, with what was left out) or `stay`: nothing could be copied, no order was
 * opened, and the sheet says why instead of closing.
 */
export async function askSame(
  copy: (orderId: string, target: { tableId: string | null }) => Promise<RepeatResult>,
  orderId: string,
  tableId: string | null,
): Promise<{ orderId: string; notice: string | null } | { stay: string }> {
  const result = await copy(orderId, { tableId });
  if (result.added.length === 0) return { stay: sameNotice(result) };
  return {
    orderId: result.order.id,
    notice: result.skipped.length > 0 ? sameNotice(result) : null,
  };
}
