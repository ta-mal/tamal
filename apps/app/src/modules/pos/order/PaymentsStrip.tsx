import type { Order, Payment } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.reversePayment;

/** What a payment is called on the screen: "Efectivo $40.00". */
export function paymentLabel(payment: Payment): string {
  return `${T.methods[payment.method] ?? payment.method} ${formatCentavos(payment.amount)}`;
}

interface Props {
  order: Order;
  /** Staff names by id, for "Autorizó". */
  names: Readonly<Record<string, string>>;
  /** Left out for a person who may not reverse: the list is then only read. */
  onReverse?: ((payment: Payment) => void) | undefined;
}

/**
 * The payments of an open check (#803): each one with its amount and, when it was reversed, why
 * and who allowed it. A live payment has "Revertir" for a person who may ask for it.
 */
export function PaymentsStrip({ order, names, onReverse }: Props) {
  const payments = order.payments ?? [];
  if (payments.length === 0) return null;
  const reasons = Object.fromEntries(T.reasons.map((r) => [r.code, r.label]));
  return (
    <section className="pos-payments" aria-label={T.list}>
      <b>{T.list}</b>
      <ul>
        {payments.map((payment) => {
          const reversal = payment.reversal ?? null;
          return (
            <li key={payment.id} data-reversed={reversal !== null}>
              <span className={reversal === null ? undefined : 'pos-payment-struck'}>
                {paymentLabel(payment)}
              </span>
              {reversal !== null ? (
                <span className="pos-void-trail">
                  {T.reversed(
                    reasons[reversal.reason_code] ?? reversal.reason_code,
                    reversal.authorized_by != null ? (names[reversal.authorized_by] ?? null) : null,
                  )}
                </span>
              ) : (
                onReverse !== undefined && (
                  <button
                    type="button"
                    className="btn btn-outline btn-pos"
                    onClick={() => {
                      onReverse(payment);
                    }}
                  >
                    {T.button}
                  </button>
                )
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
