import type { Order, OrderEvent, Payment } from '@tamal/api-client';
import { type Actor, eventOf, instantOf, PosError, reopenCycle, saved, uuidv7 } from './orderDocs';

/**
 * "Deshacer cobro" (#1287, contract 5.1 rule 2e, proposed; every payment since TM-1319): the
 * person who took a cash payment (or, since #1610, a card payment) takes it back for a few
 * seconds, with no manager's PIN. The undo
 * is new facts and nothing is deleted: the payment's `reversal` (reason `undo_charge`, nobody
 * authorizing) and, when the payment closed the bill, a `reopened` event of the same instant (a
 * part or split-part payment on an open bill needs only the reversal), so every total and the
 * corte read it like any reversed payment and the server merges it like any reversal and reopening.
 */
export const UNDO_CHARGE_REASON = 'undo_charge';
/**
 * How long the button shows, per method that may be undone this way (contract vectors
 * `undo_charge.json`): cash 10 seconds (the server accepts up to 30); since #1610 (proposed,
 * recommended default) a card 60 seconds, while the Cobrado sheet is up (the server accepts up to
 * 90), for a terminal that failed after Cobrar was tapped. Any other method needs a manager.
 */
export const UNDO_CHARGE_WINDOWS_MS = { cash: 10_000, card: 60_000 } as const;

/** How long a payment of `method` can be undone with no PIN, or null when it cannot. */
export function undoWindowMs(method: string): number | null {
  return method === 'cash' || method === 'card' ? UNDO_CHARGE_WINDOWS_MS[method] : null;
}

/** Why this payment cannot be undone this way, or null when it can. */
export function whyNotUndo(
  order: Order,
  paymentId: string,
  by: string,
  nowMs: number,
):
  | 'not_closed'
  | 'not_found'
  | 'not_yours'
  | 'not_method'
  | 'not_last'
  | 'reversed'
  | 'expired'
  | null {
  const payment = (order.payments ?? []).find((p) => p.id === paymentId);
  if (payment === undefined) return 'not_found';
  if (payment.reversal != null) return 'reversed';
  // TM-1319: every payment, a part or a split part too. A bill that stayed open needs only the
  // reversal; a cancelled or merged one has nothing to take back.
  if (order.status !== 'closed' && order.status !== 'open') return 'not_closed';
  if (payment.created_by !== by) return 'not_yours';
  const window = undoWindowMs(payment.method);
  if (window === null) return 'not_method';
  // On a closed bill only the payment that closed it (the newest one): the server exempts no
  // other, and taking an earlier one back would leave the bill closed and owing.
  const taken = Date.parse(payment.created_at);
  if (
    order.status === 'closed' &&
    (order.payments ?? []).some((p) => p.id !== paymentId && Date.parse(p.created_at) >= taken)
  ) {
    return 'not_last';
  }
  if (nowMs - Date.parse(payment.created_at) > window) return 'expired';
  return null;
}

/** The order with `paymentId` taken back and open again (see the header). */
export function undoCharge(order: Order, paymentId: string, actor: Actor): Order {
  const why = whyNotUndo(order, paymentId, actor.by, actor.now);
  if (why !== null)
    throw new PosError(`undo_${why}`, `payment ${paymentId} cannot be undone: ${why}`);
  const at = instantOf(actor.now);
  const reopens = order.status === 'closed';
  const cycle = reopenCycle(order);
  const event: OrderEvent = {
    ...eventOf('reopened', actor, at, { cycle, payment_id: paymentId }),
    id: uuidv7(actor.now),
    reason_code: UNDO_CHARGE_REASON,
  };
  const payments = (order.payments ?? []).map((p): Payment =>
    p.id === paymentId
      ? {
          ...p,
          reversal: {
            at,
            by: actor.by,
            authorized_by: null,
            authorization_proof: null,
            reason_code: UNDO_CHARGE_REASON,
            note: null,
            device_id: actor.deviceId, // #1485: the server sets the same
          },
        }
      : p,
  );
  // A bill that stayed open is open already: the reversal alone is the undo (contract 5.1 rule 2e).
  if (!reopens) return saved(order, at, { payments }, []);
  return saved(order, at, { payments, status: 'open', reopen_count: cycle }, [event]);
}
