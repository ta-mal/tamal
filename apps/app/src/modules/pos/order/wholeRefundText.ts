import type { Order, Payment } from '@tamal/api-client';
import type { WholePart } from '../../../local/wholeBill';
import { formatCentavos, S } from '../../../strings';

const METHODS: Readonly<Record<string, string>> = S.pos.reversePayment.methods;

export type How = 'card' | 'cash' | 'other';
export const howOf = (payment: Payment | undefined): How =>
  payment?.method === 'card' ? 'card' : payment?.method === 'cash' ? 'cash' : 'other';
export const methodName = (payment: Payment | undefined): string =>
  payment === undefined ? '' : (METHODS[payment.method] ?? payment.method);

/**
 * #1851: what "Devolver toda la cuenta" says goes back, one line per payment with its tip, before
 * the PIN ("Tarjeta: devolver $201.25 en la terminal") and after it ("Devuelve $201.25 en la
 * terminal de tarjeta. Aquí solo se anota.").
 */
export function wholeRefundLines(
  order: Order,
  parts: readonly WholePart[],
  when: 'before' | 'after',
): { paymentId: string; text: string }[] {
  const byId = new Map((order.payments ?? []).map((p) => [p.id, p]));
  return parts.map((part) => {
    const payment = byId.get(part.paymentId);
    const money = formatCentavos(part.amount + part.tip);
    const how = howOf(payment);
    const R = S.pos.refund;
    const text =
      when === 'before'
        ? S.pos.wholeRefund.part(money, how, methodName(payment))
        : how === 'card'
          ? R.doneCard(money)
          : how === 'cash'
            ? R.doneCash(money)
            : R.doneOther(money, methodName(payment));
    return { paymentId: part.paymentId, text };
  });
}
