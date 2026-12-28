import type { Order, Payment, QrRefundState } from '@tamal/api-client';
import { chargedOf } from '@tamal/money';
import { useState } from 'react';
import { formatCentavos, S } from '../../../strings';
import { fixable, standingFixOf } from '../../../local/changeFix';
import { cannotChange, changedPayments } from '../../../local/changeMethod';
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
  /**
   * #1326: a closed account's read-only list also says who charged and when; #1787: each
   * payment's line then carries its tip, what it charged, and cash what was handed over.
   */
  detail?: boolean | undefined;
  /**
   * #1829: "Cambiar forma de pago" on a closed account. A payment it may change
   * (`cannotChange` is null) is a button: a tap shows the action under it. Left out: read only.
   */
  onChangeMethod?: ((payment: Payment) => void) | undefined;
}

/** "14:32", or '' for an instant that does not read. */
function timeOf(at: string): string {
  const when = new Date(at);
  return Number.isNaN(when.getTime())
    ? ''
    : when.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });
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
  const time = timeOf(payment.created_at);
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
  refundStates,
  detail,
  onChangeMethod,
}: Props) {
  const payments = order.payments ?? [];
  const scroll = useScrollStop<HTMLUListElement>();
  // #1829: the payment whose actions are shown (a tap on its line)
  const [picked, setPicked] = useState<string | null>(null);
  if (payments.length === 0) return null;
  // #1829: each payment a whole change replaced, with the one that replaced it, and back
  const changes = changedPayments(order);
  const replacedBy = new Map([...changes].map(([oldId, next]) => [next.id, oldId]));
  const byId = new Map(payments.map((p) => [p.id, p]));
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
          const text = detail === true ? closedPaymentText(payment) : paymentText(payment);
          const changeable =
            detail === true &&
            onChangeMethod !== undefined &&
            cannotChange(order, payment) === null;
          const next = changes.get(payment.id);
          const before = byId.get(replacedBy.get(payment.id) ?? '');
          return (
            <li key={payment.id} data-reversed={reversal !== null}>
              {changeable ? (
                <button
                  type="button"
                  className="pos-payment-pick"
                  aria-expanded={picked === payment.id}
                  aria-label={S.pos.changeMethod.pick(text)}
                  data-testid="payment-line"
                  onClick={() => {
                    setPicked((now) => (now === payment.id ? null : payment.id));
                  }}
                >
                  {text}
                </button>
              ) : (
                <span
                  className={reversal === null ? undefined : 'pos-payment-struck'}
                  data-testid={detail === true ? 'payment-line' : undefined}
                >
                  {text}
                </span>
              )}
              {changeable && picked === payment.id && (
                <button
                  type="button"
                  className="btn btn-outline btn-pos"
                  data-testid="change-method-button"
                  onClick={() => {
                    setPicked(null);
                    onChangeMethod(payment);
                  }}
                >
                  {S.pos.changeMethod.button}
                </button>
              )}
              {before !== undefined && (
                <span className="pos-void-trail" data-testid="payment-changed-from">
                  {S.pos.changeMethod.changedFrom(T.methods[before.method] ?? before.method)}
                </span>
              )}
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
                    </>
                  );
                })()}
              {reversal !== null ? (
                <span className="pos-void-trail" data-testid="payment-reversal">
                  {reversal.reason_code === UNDO_CHARGE_REASON
                    ? T.undone
                    : next !== undefined
                      ? S.pos.changeMethod.changedTo(
                          T.methods[next.method] ?? next.method,
                          timeOf(reversal.at),
                          reversal.authorized_by != null
                            ? (names[reversal.authorized_by] ?? null)
                            : null,
                        )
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
