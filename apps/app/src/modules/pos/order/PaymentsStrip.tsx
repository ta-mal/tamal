import type { Order, Payment } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.reversePayment;

/** What a payment is called on the screen: "Efectivo $40.00". */
export function paymentLabel(payment: Payment): string {
  return `${T.methods[payment.method] ?? payment.method} ${formatCentavos(payment.amount)}`;
}

/** "Pagado por QR · $580.00 + propina $58.00" for a QR payment (#880); else `paymentLabel`. */
export function paymentText(payment: Payment): string {
  if (payment.method !== 'qr') return paymentLabel(payment);
  const tip = payment.tip ?? 0;
  return S.pos.qr.paidBy(formatCentavos(payment.amount), tip > 0 ? formatCentavos(tip) : null);
}

interface Props {
  order: Order;
  /** Staff names by id, for "Autorizó". */
  names: Readonly<Record<string, string>>;
  /** Left out for a person who may not reverse: the list is then only read. */
  onReverse?: ((payment: Payment) => void) | undefined;
  /** #880: "Reembolsar" on a QR payment, for a person who may take payments (a manager's PIN). */
  onRefund?: ((payment: Payment) => void) | undefined;
  /** QR payments whose refund was already asked this session. */
  refundAsked?: ReadonlySet<string> | undefined;
}

/**
 * The payments of an open check (#803): each one with its amount and, when it was reversed, why
 * and who allowed it. A live payment has "Revertir" for a person who may ask for it.
 */
export function PaymentsStrip({ order, names, onReverse, onRefund, refundAsked }: Props) {
  const payments = order.payments ?? [];
  if (payments.length === 0) return null;
  const reasons = {
    ...Object.fromEntries(T.reasons.map((r) => [r.code, r.label])),
    ...S.pos.qr.reasons,
  };
  return (
    <section className="pos-payments" aria-label={T.list}>
      <b>{T.list}</b>
      <ul>
        {payments.map((payment) => {
          const reversal = payment.reversal ?? null;
          return (
            <li key={payment.id} data-reversed={reversal !== null}>
              <span className={reversal === null ? undefined : 'pos-payment-struck'}>
                {paymentText(payment)}
              </span>
              {reversal !== null ? (
                <span className="pos-void-trail">
                  {T.reversed(
                    reasons[reversal.reason_code] ?? reversal.reason_code,
                    reversal.authorized_by != null ? (names[reversal.authorized_by] ?? null) : null,
                  )}
                </span>
              ) : payment.method === 'qr' ? (
                // Money moved on the provider's page: only a refund asked of the server puts it
                // back, never a reversal saved on the tablet.
                refundAsked?.has(payment.id) === true ? (
                  <span className="pos-void-trail" role="status">
                    {S.pos.qr.refundAsked}
                  </span>
                ) : (
                  onRefund !== undefined && (
                    <button
                      type="button"
                      className="btn btn-outline btn-pos"
                      onClick={() => {
                        onRefund(payment);
                      }}
                    >
                      {S.pos.qr.refund}
                    </button>
                  )
                )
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
