import type { Order, Permission } from '@tamal/api-client';
import { handOverCounts, tipRuleKind } from '../../../local/handOverTipRule';
import { holderAtClose } from '../../../local/waiterSales';
import { S } from '../../../strings';

const R = S.pos.floor.actions.tipRule;

/** Who is looking: the signed-in person and how the tablet names a staff id. */
export interface TipViewer {
  permissions: readonly Permission[];
  me: string | null;
  who: (staffId: string) => string | null;
}

/** The name of who keeps the tips by the hand-overs the server counts (null: unknown). */
function keeperName(order: Order, who: TipViewer['who']): string | null {
  const holder = holderAtClose(order);
  return holder === null ? null : who(holder);
}

/**
 * #1806 (proposed, "propina-quien-cobra"), review round 1: the line above a hand-over's names, by
 * whether the server will count the hand-over (`handOverTipRule.tipRuleKind`). When it will not,
 * the tips stay with who holds the table by the hand-overs that count (`holderAtClose`), named
 * when the tablet knows the name.
 */
export function tipRuleText(
  order: Order,
  permissions: readonly Permission[],
  me: string | null,
  who: TipViewer['who'],
): string {
  const kind = tipRuleKind(order, permissions, me);
  if (kind === 'counts') return R.counts;
  if (kind === 'self') return R.self;
  return R.manager(keeperName(order, who));
}

/**
 * #1806: the toast after Mesas' "Cambiar mesero", from the order as it is just before the change:
 * the next tips are the receiver's when the server will count it, else they stay with the keeper.
 */
export function handedToast(
  order: Order,
  viewer: TipViewer,
  move: { to: string; name: string; label: string },
): string {
  const D = S.pos.floor.done;
  return handOverCounts(order, viewer.permissions, viewer.me, move.to)
    ? D.handed(move.label, move.name)
    : D.handed(move.label, move.name, keeperName(order, viewer.who));
}
