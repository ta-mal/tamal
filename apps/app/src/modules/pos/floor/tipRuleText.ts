import type { Order, Permission } from '@tamal/api-client';
import { tipRuleKind } from '../../../local/handOverTipRule';
import { holderAtClose } from '../../../local/waiterSales';
import { S } from '../../../strings';

const R = S.pos.floor.actions.tipRule;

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
  who: (staffId: string) => string | null,
): string {
  const kind = tipRuleKind(order, permissions, me);
  if (kind === 'counts') return R.counts;
  if (kind === 'self') return R.self;
  const holder = holderAtClose(order);
  return R.manager(holder === null ? null : who(holder));
}
