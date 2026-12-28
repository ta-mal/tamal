import type { Order, OrderEvent } from '@tamal/api-client';
import type { DishRefundSigned } from '../pin/pinCrypto';
import { paymentLeft, refundAmount, refundData, standingRefunds } from './dishRefund';
import {
  type Actor,
  eventOf,
  instantOf,
  PosError,
  requireClosed,
  saved,
  textOrNull,
} from './orderDocs';
import { type WholePart, wholeBillRefund } from './wholeBill';

/** What a "Devolver un platillo" records: which dishes, which payment, who allowed it, and why. */
export interface RefundInput {
  /** The id of the `dish_refunded` event: the manager's proof is made for exactly this event. */
  eventId: string;
  paymentId: string;
  /** The drawer that pays it: this device's open shift. */
  shiftId: string;
  items: readonly { lineId: string; qty: string }[];
  /** The payment's whole tip goes back too (it stays with the waiter's payout otherwise). */
  withTip: boolean;
  reasonCode: string;
  note?: string | null;
  authorizedBy: string;
  authorizationProof: string;
}

/**
 * #1679 (proposed, recommended default "devolver-platillo"): gives back dishes of a closed check
 * on one of its payments: one `dish_refunded` event with the amount the rule gives
 * (`dishRefund.refundAmount`) and, if asked, the payment's whole tip. The check stays closed and
 * no payment is rewritten. Refused before any proof is made: a check that is not closed, a
 * payment that is not there or was reversed, dishes the rule does not allow, more than is left
 * on the payment.
 */
export function recordDishRefund(order: Order, input: RefundInput, actor: Actor): Order {
  requireClosed(order);
  if (input.authorizedBy === '' || input.authorizationProof === '') {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this refund with their PIN',
    );
  }
  if (input.reasonCode === '') throw new PosError('reason_needed', 'a refund needs a reason');
  if (input.shiftId === '') throw new PosError('no_open_shift_refund', 'no cash shift is open');
  const pay = (order.payments ?? []).find((p) => p.id === input.paymentId);
  if (pay === undefined) throw new PosError('not_found', 'no such payment on this check');
  if (pay.reversal != null) {
    throw new PosError('payment_reversed', 'a reversed payment has nothing to give back');
  }
  const amount = refundAmount(order, input.items);
  if (amount === null) {
    throw new PosError('dish_not_refundable', 'those dishes cannot be refunded (any more)');
  }
  const refunded = standingRefunds(order).some(
    (r) => r.data.payment_id === pay.id && r.data.tip > 0,
  );
  const tip = input.withTip && !refunded ? (pay.tip ?? 0) : 0;
  if (amount + tip > paymentLeft(order, pay.id)) {
    throw new PosError('refund_over_payment', 'that is more than is left on the payment');
  }
  const at = instantOf(actor.now);
  const event: OrderEvent = {
    ...eventOf('dish_refunded', actor, at, {
      payment_id: pay.id,
      shift_id: input.shiftId,
      items: input.items.map((item) => ({ line_id: item.lineId, qty: item.qty })),
      amount,
      tip,
      cycle: order.reopen_count ?? 0, // the manager's proof signs it
    }),
    id: input.eventId,
    authorized_by: input.authorizedBy,
    authorization_proof: input.authorizationProof,
    reason_code: input.reasonCode,
    note: textOrNull(input.note),
  };
  return saved(order, at, {}, [event]);
}

/**
 * #1689 (proposed): what the manager's proof of the refund `eventId` of `order` signs, read
 * from the event as `recordDishRefund` wrote it (so the proof is for exactly that money).
 */
export function refundSigned(order: Order, eventId: string): DishRefundSigned {
  const event = (order.events ?? []).find((e) => e.id === eventId);
  const data = event === undefined ? null : refundData(event);
  if (event === undefined || data === null) {
    throw new PosError('not_found', 'no such refund on this check');
  }
  return {
    orderId: order.id,
    cycle: data.cycle,
    paymentId: data.payment_id,
    shiftId: data.shift_id,
    items: data.items,
    amount: data.amount,
    tip: data.tip,
    reasonCode: event.reason_code ?? null,
    wholeBillId: data.whole_bill_id ?? null,
  };
}

/** What a "Devolver toda la cuenta" records (#1851): why, who allowed it, and one id per part. */
export interface WholeRefundInput {
  /** The `whole_bill_id` its parts share. */
  wholeBillId: string;
  /** One id per part, in the plan's order (more is fine: the extra ones go unused). */
  eventIds: readonly string[];
  /** The drawer that pays it: this device's open shift. */
  shiftId: string;
  reasonCode: string;
  /** What the sheet said goes back from each payment: a bill whose split changed is refused. */
  expectedParts: readonly WholePart[];
  authorizedBy: string;
  /** One proof per part, by event id (made from the one PIN typed). */
  proofs: Readonly<Record<string, string>>;
}

/**
 * #1851 (proposed, recommended default "devolver-toda"): gives back a whole closed bill: one
 * `dish_refunded` per part of `wholeBillRefund` (one per payment with money left), all with the
 * same `whole_bill_id`, the same dishes (every unit not yet back) and the same `at`. Refused before
 * any proof: a bill that is not closed, one with nothing left (`nothing_to_refund`), or one whose
 * parts (payment, amount, tip) are not what the sheet showed (`refund_changed`: another
 * tablet's refund arrived), so the done screen's amount per terminal is the one recorded.
 */
export function recordWholeBillRefund(order: Order, input: WholeRefundInput, actor: Actor): Order {
  requireClosed(order);
  if (input.authorizedBy === '') {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this refund with their PIN',
    );
  }
  if (input.reasonCode === '') throw new PosError('reason_needed', 'a refund needs a reason');
  if (input.shiftId === '') throw new PosError('no_open_shift_refund', 'no cash shift is open');
  const plan = wholeBillRefund(order);
  if (plan === null) {
    throw new PosError('nothing_to_refund', 'nothing is left on this bill to give back');
  }
  const same =
    plan.parts.length === input.expectedParts.length &&
    plan.parts.every((part, n) => {
      const shown = input.expectedParts[n];
      return (
        shown?.paymentId === part.paymentId &&
        shown.amount === part.amount &&
        shown.tip === part.tip
      );
    });
  if (!same) {
    throw new PosError('refund_changed', 'the bill changed: check the amount again');
  }
  if (input.eventIds.length < plan.parts.length) {
    throw new PosError('authorization_needed', 'one proof per payment is needed');
  }
  const at = instantOf(actor.now);
  const items = plan.items.map((item) => ({ line_id: item.lineId, qty: item.qty }));
  const events: OrderEvent[] = plan.parts.map((part, n) => {
    const id = input.eventIds[n] ?? '';
    const proof = input.proofs[id] ?? '';
    if (proof === '') {
      throw new PosError(
        'authorization_needed',
        'authorization needed: a manager must allow this refund with their PIN',
      );
    }
    return {
      ...eventOf('dish_refunded', actor, at, {
        payment_id: part.paymentId,
        shift_id: input.shiftId,
        items,
        amount: part.amount,
        tip: part.tip,
        cycle: order.reopen_count ?? 0, // the manager's proof signs it
        whole_bill_id: input.wholeBillId,
      }),
      id,
      authorized_by: input.authorizedBy,
      authorization_proof: proof,
      reason_code: input.reasonCode,
      note: null,
    };
  });
  return saved(order, at, {}, events);
}
