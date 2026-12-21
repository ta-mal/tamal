import type { Order, OrderEvent, Payment } from '@tamal/api-client';
import { type Actor, eventOf, instantOf, PosError, reopenCycle, saved, uuidv7 } from './orderDocs';

/**
 * "Deshacer cobro" (#1287, contract 5.1 rule 2e, proposed): the person who took a whole cash
 * payment that closed the bill takes it back for a few seconds, with no manager's PIN. The undo is
 * two new facts and nothing is deleted: the payment's `reversal` (reason `undo_charge`, nobody
 * authorizing) and a `reopened` event of the same instant, so every total and the corte read it
 * like any reversed payment and the server merges it like any reversal and reopening.
 */
export const UNDO_CHARGE_REASON = 'undo_charge';
/** How long the button shows. The server accepts an undo up to 30 seconds after the payment. */
export const UNDO_CHARGE_WINDOW_MS = 10_000;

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
  | 'not_cash'
  | 'not_last'
  | 'reversed'
  | 'expired'
  | null {
  const payment = (order.payments ?? []).find((p) => p.id === paymentId);
  if (payment === undefined) return 'not_found';
  // Only a payment that closed the bill: a part payment is taken back with a manager (Revertir).
  if (order.status !== 'closed') return 'not_closed';
  if (payment.reversal != null) return 'reversed';
  if (payment.created_by !== by) return 'not_yours';
  if (payment.method !== 'cash') return 'not_cash';
  // Only the payment that closed the bill (the newest one): the server exempts no other.
  const taken = Date.parse(payment.created_at);
  if ((order.payments ?? []).some((p) => p.id !== paymentId && Date.parse(p.created_at) >= taken)) {
    return 'not_last';
  }
  if (nowMs - Date.parse(payment.created_at) > UNDO_CHARGE_WINDOW_MS) return 'expired';
  return null;
}

/** The order with `paymentId` taken back and open again (see the header). */
export function undoCharge(order: Order, paymentId: string, actor: Actor): Order {
  const why = whyNotUndo(order, paymentId, actor.by, actor.now);
  if (why !== null)
    throw new PosError(`undo_${why}`, `payment ${paymentId} cannot be undone: ${why}`);
  const at = instantOf(actor.now);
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
          },
        }
      : p,
  );
  return saved(order, at, { payments, status: 'open', reopen_count: cycle }, [event]);
}
