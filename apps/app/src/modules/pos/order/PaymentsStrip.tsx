import type { Order, Payment, QrRefundState } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';
import { fixable, standingFixOf } from '../../../local/changeFix';
import { standingRefunds } from '../../../local/dishRefund';
import { UNDO_CHARGE_REASON } from '../../../local/undoCharge';
import { readableReason } from './reopenTrail';
import { useScrollStop } from './useScrollStop';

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
  /** #1810: "Corregir cambio" on a cash payment into the drawer. Left out: no button. */
  onFixChange?: ((payment: Payment) => void) | undefined;
  /** How the server says each QR payment's refund stands (a payment with none is absent). */
  refundStates?: ReadonlyMap<string, QrRefundState> | undefined;
  /** #1326: a closed account's read-only list also says who charged, when, and the change given. */
  detail?: boolean | undefined;
}

/** "Cobró Beto · 11:10 · Cambio $345.00": who took the payment, when, and the change given. */
function detailText(payment: Payment, names: Readonly<Record<string, string>>): string {
  const when = new Date(payment.created_at);
  const time = Number.isNaN(when.getTime())
    ? ''
    : when.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });
  const who = names[payment.created_by];
  return [
    who === undefined ? null : T.chargedBy(who),
    time === '' ? null : time,
    payment.method === 'cash' && (payment.change ?? 0) > 0
      ? T.changeGiven(formatCentavos(payment.change ?? 0))
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/**
 * The payments of an open check (#803): each one with its amount and, when it was reversed, why
 * and who allowed it. A live payment has "Revertir" for a person who may ask for it.
 */
export function PaymentsStrip({
  order,
  names,
  onReverse,
  onRefund,
  onFixChange,
  refundStates,
  detail,
}: Props) {
  const payments = order.payments ?? [];
  const scroll = useScrollStop<HTMLUListElement>();
  if (payments.length === 0) return null;
  // #1679: the dishes given back on each payment of a closed account, "1 Coca-Cola"
  const refunds = detail === true ? standingRefunds(order) : [];
  const lineNames = new Map((order.lines ?? []).map((l) => [l.id, l.name]));
  const reasons = {
    ...Object.fromEntries(T.reasons.map((r) => [r.code, r.label])),
    ...S.pos.qr.reasons,
  };
  return (
    <section className="pos-payments" aria-label={T.list}>
      <b>{T.list}</b>
      <ul
        ref={scroll.ref}
        tabIndex={scroll.tabIndex}
        aria-label={scroll.tabIndex === undefined ? undefined : T.list}
      >
        {payments.map((payment) => {
          const reversal = payment.reversal ?? null;
          return (
            <li key={payment.id} data-reversed={reversal !== null}>
              <span className={reversal === null ? undefined : 'pos-payment-struck'}>
                {paymentText(payment)}
              </span>
              {detail === true && (
                <span className="pos-void-trail" data-testid="payment-detail">
                  {detailText(payment, names)}
                </span>
              )}
              {detail === true &&
                refunds
                  .filter((r) => r.data.payment_id === payment.id)
                  .map((r) => (
                    <span key={r.event.id} className="pos-void-trail" data-testid="payment-refund">
                      {S.pos.refund.returned(
                        formatCentavos(r.data.amount),
                        T.methods[payment.method] ?? payment.method,
                        r.data.items
                          .map((i) => `${i.qty} ${lineNames.get(i.line_id) ?? ''}`.trim())
                          .join(', '),
                        r.data.tip > 0 ? formatCentavos(r.data.tip) : null,
                      )}
                    </span>
                  ))}
              {/* #1810: the change the cashier says she really gave, and "Corregir cambio" */}
              {reversal === null &&
                (() => {
                  const fixed = standingFixOf(order, payment.id);
                  return (
                    <>
                      {fixed !== null && (
                        <span className="pos-void-trail" data-testid="payment-change-fix">
                          {S.pos.changeFix.fixed(formatCentavos(fixed.data.change_given))}
                        </span>
                      )}
                      {onFixChange !== undefined && fixable(payment) && (
                        <button
                          type="button"
                          className="btn btn-outline btn-pos"
                          data-testid="fix-change-button"
                          onClick={() => {
                            onFixChange(payment);
                          }}
                        >
                          {S.pos.changeFix.button}
                        </button>
                      )}
                    </>
                  );
                })()}
              {reversal !== null ? (
                <span className="pos-void-trail">
                  {reversal.reason_code === UNDO_CHARGE_REASON
                    ? T.undone
                    : T.reversed(
                        reasons[reversal.reason_code] ?? readableReason(reversal.reason_code),
                        reversal.authorized_by != null
                          ? (names[reversal.authorized_by] ?? null)
                          : null,
                      )}
                </span>
              ) : payment.method === 'qr' ? (
                // Money moved on the provider's page: only a refund asked of the server puts it
                // back, never a reversal saved on the tablet.
                <>
                  {/* Mounted empty and kept, so a screen reader reads the note when it appears. */}
                  <span className="pos-void-trail" role="status" data-testid="refund-note">
                    {refundStates?.get(payment.id) === 'failed'
                      ? S.pos.qr.refundRefused
                      : refundStates?.has(payment.id) === true
                        ? S.pos.qr.refundAsked
                        : null}
                  </span>
                  {/* Asked and waiting: no second ask. Refused (`failed`): it may be asked again. */}
                  {onRefund !== undefined &&
                    (refundStates?.get(payment.id) ?? 'failed') === 'failed' && (
                      <button
                        type="button"
                        className="btn btn-outline btn-pos"
                        onClick={() => {
                          onRefund(payment);
                        }}
                      >
                        {S.pos.qr.refund}
                      </button>
                    )}
                </>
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
