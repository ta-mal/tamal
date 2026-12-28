import type { Order, OrderEvent } from '@tamal/api-client';
import type { ChangeFixSigned } from '../pin/pinCrypto';
import { FIX_REASON, fixable, fixData } from './changeFix';
import { type Actor, cancelCycle, eventOf, instantOf, PosError, saved } from './orderDocs';

/** What a "Corregir cambio" records: which payment, the change really given, who allowed it. */
export interface ChangeFixInput {
  /** The id of the `change_corrected` event: a manager's proof is made for exactly this event. */
  eventId: string;
  paymentId: string;
  /** The change the guest really got, in centavos. */
  changeGiven: number;
  /** A manager's PIN allowed it. Both or neither. */
  authorizedBy?: string;
  authorizationProof?: string;
}

/**
 * #1810 (proposed, recommended default "corregir-cambio"): adds to `order` a `change_corrected`
 * event naming a cash payment of it, the shift the payment is in and the change the guest really
 * got. The payment is never rewritten; a second correction of the same payment replaces the first
 * by its own clock (`changeFix.standingFixes`). Refused: a payment that is not there, is not cash
 * into the drawer (a waiter's cash at the table is another's), or was reversed; a change that is
 * not a whole number of centavos from 0 up.
 */
export function recordChangeFix(order: Order, input: ChangeFixInput, actor: Actor): Order {
  const pay = (order.payments ?? []).find((p) => p.id === input.paymentId);
  if (pay === undefined) throw new PosError('not_found', 'no such payment on this check');
  if (pay.reversal != null) {
    throw new PosError('payment_reversed', 'a reversed payment has no change to correct');
  }
  if (!fixable(pay)) {
    throw new PosError('change_not_fixable', 'only the change of a cash payment can be corrected');
  }
  if (!Number.isSafeInteger(input.changeGiven) || input.changeGiven < 0) {
    throw new PosError(
      'invalid_amount',
      'the change given is a whole number of centavos, 0 or more',
    );
  }
  if ((input.authorizedBy === undefined) !== (input.authorizationProof === undefined)) {
    throw new PosError(
      'authorization_needed',
      'a manager and the proof of their PIN come together',
    );
  }
  const at = instantOf(actor.now);
  const event: OrderEvent = {
    ...eventOf('change_corrected', actor, at, {
      payment_id: pay.id,
      shift_id: pay.shift_id,
      change_given: input.changeGiven,
      cycle: cancelCycle(order), // the manager's proof signs it
    }),
    id: input.eventId,
    reason_code: FIX_REASON,
    ...(input.authorizedBy === undefined
      ? {}
      : {
          authorized_by: input.authorizedBy,
          authorization_proof: input.authorizationProof ?? null,
        }),
  };
  return saved(order, at, {}, [event]);
}

/**
 * What the manager's proof of the correction `eventId` of `order` signs, read from the event as
 * `recordChangeFix` wrote it (so the proof is for exactly that change, payment and drawer).
 */
export function changeFixSigned(order: Order, eventId: string): ChangeFixSigned {
  const event = (order.events ?? []).find((e) => e.id === eventId);
  const data = event === undefined ? null : fixData(event);
  if (data === null) throw new PosError('not_found', 'no such change correction on this check');
  return {
    orderId: order.id,
    cycle: data.cycle,
    paymentId: data.payment_id,
    shiftId: data.shift_id,
    changeGiven: data.change_given,
  };
}
