import type { Order, Payment, QrRefundState } from '@tamal/api-client';
import { chargedOf } from '@tamal/money';
import { formatCentavos, S } from '../../../strings';
import { fixable, standingFixOf } from '../../../local/changeFix';
import { standingRefunds } from '../../../local/dishRefund';
import { isTipOnly } from '../../../local/tipAfterDocs';
import { UNDO_CHARGE_REASON } from '../../../local/undoCharge';
import { readableReason } from './reopenTrail';
import { useScrollStop } from './useScrollStop';

const T = S.pos.reversePayment;

/**
 * What a payment is called on the screen: "Efectivo $40.00"; #2043: a tip added after the charge
 * "Propina · Tarjeta $32.25".
 */
export function paymentLabel(payment: Payment): string {
  const method = T.methods[payment.method] ?? payment.method;
  if (isTipOnly(payment)) return T.tipOnly(method, formatCentavos(payment.tip ?? 0));
  return `${method} ${formatCentavos(payment.amount)}`;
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
  /** #2043: "Agregar propina" on a standing card or cash charge of a closed bill. Left out: none. */
  onAddTip?: ((payment: Payment) => void) | undefined;
  /** #2043: why "Agregar propina" cannot be used now (no shift open): shown disabled with it. */
  addTipBlocked?: string | null | undefined;
  /** How the server says each QR payment's refund stands (a payment with none is absent). */
  refundStates?: ReadonlyMap<string, QrRefundState> | undefined;
  /**
   * #1326: a closed account's read-only list also says who charged and when; #1787: each
   * payment's line then carries its tip, what it charged, and cash what was handed over.
   */
  detail?: boolean | undefined;
}

/**
 * #1787: a payment of a closed account with its tip, so its figures add up on screen: "Efectivo
 * $85.00 + propina $8.50 · recibido $200.00 · cambio $106.50" (received = amount + tip + change,
 * the contract's rule) or "Tarjeta $130.00 + propina $19.50 = $149.50 cobrados". Every figure is
 * the payment's own; what it charged is `@tamal/money`'s. The receipt prints the same figures
 * (`receiptTicket`: "Recibido" when cash was handed over, else "Cobrado" with a tip). A QR payment
 * keeps its own words.
 */
export function closedPaymentText(payment: Payment): string {
  if (isTipOnly(payment)) return paymentLabel(payment); // #2043: the tip is all it charged
  const tip = payment.tip ?? 0;
  const charged = tip > 0 ? formatCentavos(chargedOf(payment)) : null;
  if (payment.method === 'qr') return T.closedQr(paymentText(payment), charged);
  const change = payment.change ?? 0;
  return T.closedPayment(
    paymentLabel(payment),
    tip > 0 ? formatCentavos(tip) : null,
    charged,
    payment.tendered == null ? null : formatCentavos(payment.tendered),
    change > 0 ? formatCentavos(change) : null,
  );
}

/** "Cobró Beto · 11:10": who took the payment and when (the change is on the payment's line). */
function detailText(payment: Payment, names: Readonly<Record<string, string>>): string {
  const when = new Date(payment.created_at);
  const time = Number.isNaN(when.getTime())
    ? ''
    : when.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });
  const who = names[payment.created_by];
  return [who === undefined ? null : T.chargedBy(who), time === '' ? null : time]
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
  onAddTip,
  addTipBlocked = null,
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
              <span
                className={reversal === null ? undefined : 'pos-payment-struck'}
                data-testid={detail === true ? 'payment-line' : undefined}
              >
                {detail === true ? closedPaymentText(payment) : paymentText(payment)}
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
                        // #1851: each part of a whole-bill refund names every dish: say so once
                        r.data.whole_bill_id !== undefined
                          ? S.pos.wholeRefund.dishes
                          : r.data.items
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
                      {onAddTip !== undefined &&
                        (payment.method === 'card' || payment.method === 'cash') &&
                        !isTipOnly(payment) && (
                          <>
                            <button
                              type="button"
                              className="btn btn-outline btn-pos"
                              disabled={addTipBlocked !== null}
                              data-testid="add-tip-button"
                              onClick={() => {
                                onAddTip(payment);
                              }}
                            >
                              {S.pos.tipAfter.button}
                            </button>
                            {addTipBlocked !== null && (
                              <span className="pos-void-trail">{addTipBlocked}</span>
                            )}
                          </>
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
