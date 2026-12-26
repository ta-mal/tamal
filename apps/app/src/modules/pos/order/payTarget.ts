import type { Order } from '@tamal/api-client';
import { leftoverChecks, payableChecks } from '../../../local/leftoverChecks';
import { S } from '../../../strings';
import type { Origins } from '../../../local/lineOrigins';
import { originCheckName } from './origins';
import { seatCheckName } from './seatChecks';

/** What the order screen's Cobrar will charge, and the part it names when the table is split. */
export interface PayTarget {
  /** Integer centavos: the amount of the check the pay sheet opens on. */
  due: number;
  /** "Parte 1 de 2" and the like; null when the table is not split. */
  part: string | null;
}

/**
 * The check Cobrar opens on is the first one with something left (`payableChecks`, the same list
 * and order the pay sheet uses), so the button says that check's own amount (#1164), not the
 * whole table's. Nothing is added up or divided here: the figure is the check's `totals.due`.
 */
export function payTarget(order: Order, origins: Origins | null = null): PayTarget {
  const inSplit = order.checks.filter((check) => check.in_split !== false);
  const first = payableChecks(order)[0];
  const split = inSplit.length > 1 || leftoverChecks(order).length > 0;
  if (!split || first === undefined) return { due: order.totals.due, part: null };
  const T = S.pos.split;
  const part =
    first.in_split === false
      ? S.pos.pay.previousCheck
      : (seatCheckName(order, first) ??
        // #1621: after a split by origin, "Mesa 2".
        originCheckName(order, origins, first) ??
        (first.equal_part
          ? T.partOf(first.equal_part.part, first.equal_part.parts)
          : inSplit.length > 1
            ? T.checkOf(first.seq, inSplit.length)
            : T.checkAlone(first.seq)));
  return { due: first.totals.due, part };
}
