import type { CashMovement, Centavos, Order, Payment } from '@tamal/api-client';
import { standingFixOf } from './changeFix';
import { standingRefunds } from './dishRefund';
import { waiterAt } from './handOvers';
import { type Actor, instantOf, PosError, saved, uuidv7 } from './orderDocs';
import { isBigTipOn, referenceFor, type TakenMethod } from './paymentDocs';

/**
 * #1829 (proposed, recommended default "cambiar-forma-de-pago", waiter loop r51): "Cambiar forma
 * de pago" on a closed bill, with one manager's PIN and no reopening. Two facts, nothing rewritten
 * (contract section 5.15): the payment's reversal (reason `change_method`, the manager in
 * `authorized_by`; its `at` and `by` say when and who) and a new payment of the same check, amount,
 * tip and drawer with another method, naming the one it replaces (`replaces_payment_id`) and dated
 * its `created_at` (the guest paid then: the day, the waiter's tip and sale stay as they were).
 * The rules are the server's
 * (`tamal_pos_core.change_method`), read the same here; shared vectors `change_method.json`.
 */
export const CHANGE_METHOD_REASON = 'change_method';

/** The methods a payment may be changed to on the closed bill, in the order the sheet shows. */
export const CHANGE_TO: readonly TakenMethod[] = ['card', 'transfer', 'cash'];

/**
 * The payments of `order` changed to another method by a whole change, each with the payment that
 * replaced it: a payment names it (`replaces_payment_id`) with the same check, amount, tip and
 * drawer (`shift_id`) and another method (neither a QR payment), dated the same millisecond as it
 * and taken by its reversal's `by`, and that reversal has the reason `change_method`. The server's
 * `changed_payments`, the same pairs.
 */
export function changedPayments(order: Order): ReadonlyMap<string, Payment> {
  const payments = order.payments ?? [];
  const byId = new Map(payments.map((p) => [p.id, p]));
  const found = new Map<string, Payment>();
  for (const next of payments) {
    const old = next.replaces_payment_id == null ? undefined : byId.get(next.replaces_payment_id);
    if (old === undefined || old.id === next.id) continue;
    const back = old.reversal;
    if (back?.reason_code !== CHANGE_METHOD_REASON) continue;
    if (next.check_id !== old.check_id || next.amount !== old.amount) continue;
    if ((next.tip ?? 0) !== (old.tip ?? 0) || next.shift_id !== old.shift_id) continue;
    if (next.method === old.method || next.method === 'qr' || old.method === 'qr') continue;
    if (Date.parse(next.created_at) !== Date.parse(old.created_at) || next.created_by !== back.by)
      continue;
    // two whole changes of one payment (two tablets offline): the first by id names it, as a
    // reading; the server flags the bill paid twice either way
    if (!found.has(old.id) || next.id < (found.get(old.id)?.id ?? '')) found.set(old.id, next);
  }
  return found;
}

/**
 * Why a payment of a closed bill offers no "Cambiar forma de pago", or null when it does: it is
 * reversed, a QR payment (only the server's refund moves that money), a dish refund gave
 * something back on it (the refund names this payment, so it stays), or a counted "Corregir
 * cambio" (#1810) says the guest got other change than was due: the correction goes with the
 * payment, so reversing it would drop the difference from the drawer and the corte while "Devuelve
 * al cliente" gives back only the payment.
 */
export function cannotChange(order: Order, payment: Payment): string | null {
  if (order.status !== 'closed') return 'order_not_closed';
  if (payment.reversal != null) return 'already_reversed';
  if (payment.method === 'qr') return 'qr_refund_only';
  if (standingRefunds(order).some((r) => r.data.payment_id === payment.id)) {
    return 'change_refunded';
  }
  // TODO: a plain reversal (after a reopening) of a payment with a counted change correction
  // drops the correction's difference from the drawer and the corte the same way (#1810's rule).
  if ((standingFixOf(order, payment.id)?.difference ?? 0) !== 0) return 'change_fixed';
  return null;
}

/**
 * Who gives a changed cash payment back to the guest: the waiter who took it at the table
 * (`at_table`) while no receipt covers it yet (it is still in her hand), else the drawer (cash rung
 * in at the register, or a waiter's cash a cashier already received: #1824, the drawer that
 * received it gives it back). `movements` are the standing ones this tablet holds.
 */
export function cashBackFrom(
  payment: Payment,
  movements: readonly CashMovement[],
): 'waiter' | 'drawer' {
  if (payment.at_table !== true) return 'drawer';
  const received = movements.some(
    (m) => m.kind === 'cash_in' && (m.covers_payment_ids ?? []).includes(payment.id),
  );
  return received ? 'drawer' : 'waiter';
}

export interface ChangeMethodInput {
  method: TakenMethod;
  /** A transfer's tracking key (required) or a card's last digits (optional). */
  reference?: string | null | undefined;
  /** The manager whose PIN allowed it (`pos.void`) and the proof of the reversal. */
  authorizedBy: string;
  authorizationProof: string;
  /** #1449: the person collects cash at the table: new cash is hers to hand over. */
  atTable?: boolean | undefined;
  /** The person holds `pos.discount`: the carried tip, if big (#858), needs nobody else. */
  mayAllowBigTip?: boolean | undefined;
  /** A big carried tip allowed by the same manager's PIN: the proof for the new payment. */
  tipProof?: string | undefined;
  /** The new payment's id, when the caller made a proof for it. */
  newId?: string | undefined;
}

/**
 * The closed order with `paymentId` changed to `input.method`: its reversal now and the new
 * payment, dated the old one's `created_at`, into the same drawer, which must be the one this
 * tablet pays into now (`shiftId`): the drawer that took the money gives it back, so no drawer
 * ends over and another short. It stays closed. Cash carries the money as handed over (`tendered`
 * = amount + tip, no change). A `PosError` says what to fix.
 */
export function changePaymentMethod(
  order: Order,
  paymentId: string,
  input: ChangeMethodInput,
  actor: Actor,
  shiftId: string,
): Order {
  const old = (order.payments ?? []).find((p) => p.id === paymentId);
  if (old === undefined) {
    throw new PosError('payment_not_found', `payment ${paymentId} is not on the order`);
  }
  const why = cannotChange(order, old);
  if (why !== null) throw new PosError(why, `payment ${paymentId} cannot change its method`);
  if (input.method === old.method) {
    throw new PosError('same_method', `payment ${paymentId} is already ${old.method}`);
  }
  if (old.shift_id !== shiftId) {
    throw new PosError('other_drawer', `payment ${paymentId} is in another drawer`);
  }
  if (input.authorizedBy === '' || input.authorizationProof === '') {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this change with their PIN',
    );
  }
  const reference = input.method === 'cash' ? null : referenceFor(input.method, input.reference);
  const blank = (input.reference ?? '').trim() === '';
  if (input.method !== 'cash' && reference === null && !(input.method === 'card' && blank)) {
    const code =
      input.method === 'card' ? 'reference_invalid' : `${input.method}_reference_invalid`;
    throw new PosError(code, `a ${input.method} payment needs its reference`);
  }
  const at = instantOf(actor.now);
  const tip = (old.tip ?? 0) as Centavos;
  const reversed: Payment = {
    ...old,
    reversal: {
      at,
      by: actor.by,
      authorized_by: input.authorizedBy,
      authorization_proof: input.authorizationProof,
      reason_code: CHANGE_METHOD_REASON,
      note: null,
      device_id: actor.deviceId,
    },
  };
  const rest = (order.payments ?? []).map((p) => (p.id === paymentId ? reversed : p));
  // #858: the carried tip is judged on the check without the payment it leaves
  const bigTip = bigTipOnceChanged(order, old);
  if (bigTip && input.mayAllowBigTip !== true && input.tipProof === undefined) {
    throw new PosError('authorization_needed', 'a tip this big needs a manager PIN');
  }
  const cash = input.method === 'cash';
  const next = {
    id: input.newId ?? uuidv7(actor.now),
    check_id: old.check_id,
    shift_id: old.shift_id,
    method: input.method,
    amount: old.amount,
    tip,
    tip_approval:
      bigTip && input.mayAllowBigTip !== true && input.tipProof !== undefined
        ? { authorized_by: input.authorizedBy, authorization_proof: input.tipProof }
        : null,
    tendered: cash ? ((old.amount + tip) as Centavos) : null,
    change: cash ? (0 as Centavos) : null,
    reference,
    // her cash at the table only when she held the table when the guest paid: else the tip
    // would be in her hand while it is owed to the waiter who held it
    ...(cash && input.atTable === true && waiterAt(order, Date.parse(old.created_at)) === actor.by
      ? { at_table: true }
      : {}),
    replaces_payment_id: old.id,
    created_at: old.created_at,
    created_by: actor.by,
    device_id: actor.deviceId,
    reversal: null,
  } as Payment;
  return saved(order, at, { payments: [...rest, next] });
}

/**
 * Whether the tip `old` carries is a big tip on its check once `old` is out of it (#858): judged
 * against the check's other live tips, as the new payment will be.
 */
function bigTipOnceChanged(order: Order, old: Payment): boolean {
  if ((old.tip ?? 0) === 0) return false;
  const others = (order.payments ?? []).filter((p) => p.id !== old.id);
  return isBigTipOn(saved(order, order.updated_at, { payments: others }), {
    checkId: old.check_id,
    method: 'card',
    amount: old.amount,
    tip: old.tip ?? 0,
  });
}

/** Whether changing `paymentId` needs a proof for its carried tip from the same PIN (#858). */
export function changeNeedsTipProof(order: Order, paymentId: string): boolean {
  const old = (order.payments ?? []).find((p) => p.id === paymentId);
  return old !== undefined && bigTipOnceChanged(order, old);
}
