import type { Order } from '@tamal/api-client';
import { S } from '../../../strings';
import { messageOf } from '../useOrderActions';
import { undoStillApplies } from './tableActions';

const D = S.pos.floor.done;
/** What Deshacer throws when the order is no longer as this tablet left it. */
export const STALE = 'stale-undo';
/** #1718: a Deshacer of "Pasar todas" that gave back some tables, not all (`cause`: the counts). */
const PARTIAL = 'partial-undo';

/** What the floor says when a Deshacer did not undo everything. */
export function undoFailure(error: unknown): string {
  if (!(error instanceof Error)) return messageOf(error);
  if (error.message === STALE) return D.changedMeanwhile;
  if (error.message === PARTIAL) {
    const { back, left } = error.cause as { back: number; left: number };
    return D.undonePart(back, left);
  }
  return messageOf(error);
}

export interface HandAllDeps {
  /** The floor's orders as they are by now (another tablet may have changed them). */
  current: () => readonly Order[];
  changeWaiter: (orderId: string, staffId: string) => Promise<unknown>;
  /** Shows the toast; the floor's `say` also clears the error line. */
  say: (toast: { text: string; undo: () => Promise<void> }) => void;
  setFailure: (text: string | null) => void;
  /** Closes the table's actions. */
  close: () => void;
  /**
   * #1806 review round 1: whether handing `order` to `to` moves its next tips
   * (`handOverTipRule.handOverCounts`), read before the hand-over; the toast says so. Default:
   * every one counts.
   */
  counts?: (order: Order, to: string) => boolean;
}

/**
 * #1718 "pasar-todas": every open order of a waiter to another, each its own hand-over (the
 * same `changeWaiter`, so the server checks each as one). An order another tablet took from the
 * holder meanwhile is left as it is. "Deshacer" hands back those still with the new waiter.
 * Throws (for the sheet to say) only when nothing moved because a save failed.
 */
export async function handOverAll(
  deps: HandAllDeps,
  orders: readonly Order[],
  staffId: string,
  name: string,
): Promise<void> {
  const handed: { id: string; before: string }[] = [];
  let failed: unknown = null;
  let failures = 0;
  // #1806: every table that moved also moves its next tips (else the toast says a manager must)
  let counted = true;
  for (const order of orders) {
    const now = deps.current().find((each) => each.id === order.id);
    if (now?.assigned_to !== order.assigned_to) continue;
    const counts = deps.counts?.(now, staffId) ?? true;
    try {
      await deps.changeWaiter(order.id, staffId);
      handed.push({ id: order.id, before: order.assigned_to });
      counted &&= counts;
    } catch (error: unknown) {
      failures += 1;
      failed ??= error;
    }
  }
  if (handed.length === 0 && failed !== null) {
    throw failed instanceof Error ? failed : new Error(STALE);
  }
  deps.close();
  if (handed.length === 0) {
    deps.setFailure(D.handedNone);
    return;
  }
  deps.say({
    text: D.handedAll(handed.length, name, counted),
    undo: async () => {
      let back = 0;
      let left = 0;
      let error: unknown = null;
      for (const { id, before } of handed) {
        const now = deps.current().find((each) => each.id === id);
        if (!undoStillApplies(now, { staffId })) {
          left += 1;
          continue;
        }
        try {
          await deps.changeWaiter(id, before);
          back += 1;
        } catch (failure: unknown) {
          left += 1;
          error ??= failure;
        }
      }
      if (left === 0) return;
      if (back > 0) throw new Error(PARTIAL, { cause: { back, left } });
      if (error instanceof Error) throw error;
      throw new Error(STALE);
    },
  });
  // Review round 1: after the toast, whose `say` clears the error line, so a table that did not
  // move is said.
  if (failed !== null) {
    deps.setFailure(D.handedSome(failures, messageOf(failed)));
  }
}
