import type { Centavos, Order, Payment } from '@tamal/api-client';
import { isBigTip, MoneyError } from '@tamal/money';
import { type Actor, instantOf, PosError, saved, uuidv7 } from './orderDocs';

/**
 * #2043 (proposed, recommended default, waiter loop r106): "Agregar propina" on a closed bill.
 * The guest remembers the tip after the card was charged: one more payment on the check that
 * carries only the tip (`amount` 0, contract `Payment`), the order staying closed. No reopen, no
 * reversal, no manager's PIN; the charge already taken is never rewritten (contract 5.1). The
 * server merges it by id like any payment and counts it as a tip, never as a sale.
 */

/** A tip after the charge goes on the card terminal again or into the drawer in cash. */
export type TipAfterMethod = 'card' | 'cash';

export interface TipAfterInput {
  /** The check the charged payment was on: its total is what the percent chips are of. */
  checkId: string;
  method: TipAfterMethod;
  /** Whole centavos, from 1. */
  tip: number;
  /** Card only (#1399): the terminal it went through, when the branch has any in use. */
  terminalId?: string | null | undefined;
  /** The person holds `pos.discount`: a big tip (#858) is theirs to allow. */
  mayAllowBigTip?: boolean | undefined;
  /** Cash only (#1449): a waiter who collects at the table keeps this cash (`at_table`). */
  atTable?: boolean | undefined;
}

/** Whether `tip` makes the tips of `checkId` a big tip (#858, over 30 % of the check). */
export function isBigTipAfter(order: Order, checkId: string, tip: number): boolean {
  const check = order.checks.find((each) => each.id === checkId);
  if (check === undefined || tip <= 0) return false;
  try {
    return isBigTip((check.totals.tip + tip) as Centavos, check.totals.total);
  } catch (error) {
    if (error instanceof MoneyError) return true; // not carryable money: never silently small
    throw error;
  }
}

/** The tip a check can still take: all its tips together are at most its total (`addPayment`). */
export function tipRoom(order: Order, checkId: string): number {
  const check = order.checks.find((each) => each.id === checkId);
  return check === undefined ? 0 : Math.max(0, check.totals.total - check.totals.tip);
}

/**
 * The closed order with one tip-only payment on a check, into `shiftId` (this tablet's open
 * shift), or a `PosError` that says what to fix. A tip over 30 % of the check (with its other
 * tips) needs a person who may discount; a manager's PIN is not asked here (the bill is reopened
 * for that, as before).
 */
export function addTipAfter(
  order: Order,
  input: TipAfterInput,
  actor: Actor,
  shiftId: string,
): Order {
  if (order.status !== 'closed') {
    throw new PosError('order_not_closed', `order ${order.folio} is ${order.status}`);
  }
  // TODO: #2085 how old a bill may be for a tip added after (ERMO to decide; server flags it)
  if (shiftId === '') throw new PosError('no_open_shift_tip', 'no cash shift is open');
  const check = order.checks.find((each) => each.id === input.checkId);
  if (check === undefined) {
    throw new PosError('check_not_found', `check ${input.checkId} is not in the order`);
  }
  if (!Number.isSafeInteger(input.tip) || input.tip < 1) {
    throw new PosError('tip_invalid', 'the tip is not centavos');
  }
  // Compared as room left, not as a sum: a huge tip must not overflow into a `MoneyError` (#713).
  if (input.tip > tipRoom(order, check.id)) {
    throw new PosError('tip_invalid', 'the tip is more than the check');
  }
  if (isBigTipAfter(order, check.id, input.tip) && input.mayAllowBigTip !== true) {
    throw new PosError('big_tip_after', 'a tip this big needs a manager: reopen the bill');
  }
  const at = instantOf(actor.now);
  const cash = input.method === 'cash';
  const payment = {
    id: uuidv7(actor.now),
    check_id: check.id,
    shift_id: shiftId,
    method: input.method,
    amount: 0 as Centavos,
    tip: input.tip as Centavos,
    tip_approval: null,
    // Cash: exactly the tip was handed over, so no change; a card has neither.
    tendered: (cash ? input.tip : null) as Centavos | null,
    change: (cash ? 0 : null) as Centavos | null,
    reference: null,
    ...(input.method === 'card' && input.terminalId != null
      ? { terminal_id: input.terminalId }
      : {}),
    ...(cash && input.atTable === true ? { at_table: true } : {}),
    created_at: at,
    created_by: actor.by,
    device_id: actor.deviceId,
    reversal: null,
  } as Payment;
  return saved(order, at, { payments: [...(order.payments ?? []), payment] });
}

/** A payment that carries only a tip, added after the charge (#2043). */
export function isTipOnly(payment: Pick<Payment, 'amount' | 'tip'>): boolean {
  return payment.amount === 0 && (payment.tip ?? 0) > 0;
}
