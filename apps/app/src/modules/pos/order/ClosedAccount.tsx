import { hasPermission, type Order, type OrderLine, type Payment } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import { useEffect, useMemo, useState } from 'react';
import { freeReason } from '../../../local/closeAtZero';
import { billNow, paymentLeft, refundableLines } from '../../../local/dishRefund';
import { useOrderCommands } from '../../../local/orderStore';
import { standingWalkout, walkoutAmount } from '../../../local/walkout';
import { wholeBillRefund } from '../../../local/wholeBill';
import { formatCentavos, S } from '../../../strings';
import { closedDue } from '../closedDue';
import { usePosContext } from '../PosContext';
import { isSent } from '../orders';
import { printerCutOff } from '../printCutOff';
import { UndoOnSheet } from '../UndoChargeToast';
import { clearUndo, useUndoOffer } from '../undoOffer';
import { messageOf, printFailureText } from '../useOrderActions';
import '../bill.css';
import '../closedAccount.css';
import { billView } from './billView';
import { ClosedFactura } from './ClosedFactura';
import { ClosedVoids } from './ClosedVoids';
import { counts } from './lines';
import { PaymentsStrip } from './PaymentsStrip';
import { firstNameOf } from './senders';

/** The live, sent line a bill row stands for, or null (an unsent line has nothing to remake). */
function remakeable(order: Order, lineId: string): OrderLine | null {
  const line = order.lines?.find((l) => l.id === lineId);
  return line !== undefined && counts(line) && isSent(line) ? line : null;
}

/**
 * #1326: a closed account, read on screen: the dishes, the total, every payment with who took it,
 * when and the change given (a guest who disputes the change is answered without reopening it),
 * "Reimprimir recibo" for a person who may take payments and "Reabrir cuenta" (a manager's PIN
 * asks for itself). Every figure is one the order already carries.
 */
export function ClosedAccount({
  order,
  names,
  weightItems,
  offMenuItems,
  onRemake,
  onRefund,
  onRefundWhole,
  onFixChange,
  onChangeMethod,
  onReopen,
  onSame,
  remakeNote = null,
  discountReasons = {},
}: {
  order: Order;
  names: Readonly<Record<string, string>>;
  /** #1854: the labels of the discount reasons, for "Cerrada sin cobro · Comida de personal". */
  discountReasons?: Readonly<Record<string, string>>;
  weightItems?: ReadonlySet<string> | undefined;
  /** #1930: the hidden "Fuera de menú" items, so two such dishes stay two rows. */
  offMenuItems?: ReadonlySet<string> | undefined;
  /** #1597: "Rehacer" on a sent dish of this paid check (it stays closed). Left out: no button. */
  onRemake?: (line: OrderLine) => void;
  /** #2095: what the last "Rehacer" on this bill did ("La cuenta sigue pagada"), or null. */
  remakeNote?: { bad: boolean; text: string } | null;
  /** #1679: "Devolver un platillo" (a manager's PIN asks for itself). Left out: no button. */
  onRefund?: (() => void) | undefined;
  /** #1851: "Devolver toda la cuenta" (a manager's PIN asks for itself). Left out: no button. */
  onRefundWhole?: (() => void) | undefined;
  /** #1810: "Corregir cambio" on a cash payment (a person who may take payments). Left out: none. */
  onFixChange?: ((payment: Payment) => void) | undefined;
  /** #1829: "Cambiar forma de pago" on a payment (a manager's PIN asks for itself). */
  onChangeMethod?: ((payment: Payment) => void) | undefined;
  onReopen: () => void;
  /** TM-1844: "Pedir lo mismo" (a person who may sell; no PIN, it only starts a draft). */
  onSame?: (() => void) | undefined;
}) {
  const T = S.pos.reopen;
  // The 10-second "Deshacer cobro" of this very account stays, as a button beside "Reabrir
  // cuenta" (#1334; the toast would sit over it, so the button hides the toast). Another
  // account's offer has no business here: it goes.
  const standing = useUndoOffer();
  const undoPayment = standing?.orderId === order.id ? standing.paymentId : null;
  useEffect(() => {
    if (undoPayment === null) clearUndo();
  }, [undoPayment]);
  const pos = usePosContext();
  const commands = useOrderCommands();
  const view = useMemo(
    () => billView(order, undefined, [], weightItems, offMenuItems),
    [order, weightItems, offMenuItems],
  );
  // #1787: after a dish refund, what it gave back and what the bill is worth now (the receipt
  // reprinted then prints the same two figures)
  const after = useMemo(() => billNow(order), [order]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const mayReprint = pos !== null && hasPermission(pos.permissions, 'pos.pay');
  // #1679: "Devolver un platillo" for a person who may take payments, while a dish and a payment
  // with something left to give back remain
  // #1851: once "Total actual" is $0.00 the bill was given back whole: nothing more to refund,
  // and reopening it would only charge a refunded bill again
  const allBack = after !== null && after.now === 0;
  const mayRefund =
    onRefund !== undefined &&
    mayReprint &&
    !allBack &&
    refundableLines(order).length > 0 &&
    (order.payments ?? []).some((p) => p.reversal == null && paymentLeft(order, p.id) > 0);
  // #1851: "Devolver toda la cuenta" while there is something left to give back that way
  const mayRefundWhole =
    onRefundWhole !== undefined && mayReprint && !allBack && wholeBillRefund(order) !== null;
  // #1854: closed at $0.00 with no payment standing (a staff meal): say so, and why
  const free =
    order.totals.total === 0 &&
    (order.lines ?? []).some(counts) &&
    !(order.payments ?? []).some((p) => p.reversal == null);
  const freeCode = free ? freeReason(order) : null;
  // #1988: closed with something still due (a dish another tablet rang offline before the close)
  const owed = closedDue(order);
  // TM-2342: a guest who left without paying, with a manager's say-so: said plainly, and no
  // "Pide factura" (nothing was paid for the part that was let go)
  const walkout = standingWalkout(order);
  const walkoutWho =
    walkout?.authorized_by == null ? '' : firstNameOf(names[walkout.authorized_by] ?? '');
  const closed = order.closed_at == null ? null : new Date(order.closed_at);
  const time =
    closed === null || Number.isNaN(closed.getTime())
      ? null
      : closed.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });
  const reprint = () => {
    if (commands === null || busy) return;
    setBusy(true);
    setNote({ bad: false, text: S.pos.floor.reprinting });
    commands.reprintReceipt(order.id).then(
      (outcome) => {
        setBusy(false);
        setNote(
          outcome.ok
            ? { bad: false, text: S.pos.floor.reprinted(order.folio) }
            : {
                bad: true,
                text: printerCutOff(outcome.reason)
                  ? S.pos.floor.reprintOffline(order.folio)
                  : S.pos.floor.reprintFailed(order.folio, printFailureText(outcome.reason)),
              },
        );
      },
      (failure: unknown) => {
        setBusy(false);
        setNote({ bad: true, text: messageOf(failure) });
      },
    );
  };
  return (
    <section className="pos-closed-account" aria-label={T.closedTitle} data-testid="closed-account">
      <div className="pos-closed-head">
        <b>{T.closedTitle}</b>
        {/* #1988: "Ya está pagada" never sits above "Falta cobrar" */}
        {(time !== null || (owed === null && walkout === null)) && (
          <span>{time === null ? T.closedBody : T.closedAt(time)}</span>
        )}
        {walkout !== null && (
          <p className="pos-receipt-note is-bad" role="alert" data-testid="closed-walkout">
            <b>
              {S.pos.floor.closedWalkout(
                formatCentavos(walkoutAmount(order)),
                walkoutWho === '' ? null : walkoutWho,
              )}
            </b>
          </p>
        )}
        {free && (
          <span data-testid="closed-free">
            {T.closedFree(freeCode === null ? null : (discountReasons[freeCode] ?? null))}
          </span>
        )}
        {owed !== null && (
          <p className="pos-receipt-note is-bad" role="alert" data-testid="closed-due">
            <b>{T.closedDue(formatCentavos(owed.due))}</b> {T.closedDueHint}
          </p>
        )}
      </div>
      <div className="pos-bill">
        <div>
          <h3 className="pos-closed-sub">{T.closedDishes}</h3>
          {view.rows.length === 0 ? (
            <p className="pos-detail-empty">{T.closedNoDishes}</p>
          ) : (
            <ul className="pos-bill-lines" data-testid="closed-lines">
              {view.rows.map((row) => (
                <li key={row.id}>
                  <span>
                    {formatLineQty({ qty: row.qty, menu_item_id: row.menuItemId }, weightItems)}{' '}
                    {row.name}
                    {row.extras.map((extra, at) => (
                      <small key={`${String(at)}-${extra}`} className="pos-bill-extra">
                        + {extra}
                      </small>
                    ))}
                  </span>
                  <span className="pos-bill-money">{formatCentavos(row.gross)}</span>
                  {onRemake !== undefined && remakeable(order, row.id) !== null && (
                    <button
                      type="button"
                      className="pos-remake-btn"
                      aria-label={S.pos.remake.buttonLine(row.name)}
                      onClick={() => {
                        const line = remakeable(order, row.id);
                        if (line !== null) onRemake(line);
                      }}
                    >
                      {S.pos.remake.button}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {/* #1970: the voided dishes stay on the paid bill, struck through, with who and why */}
          <ClosedVoids order={order} names={names} weightItems={weightItems} />
        </div>
        <div className="pos-bill-close">
          <dl className="pos-bill-sums">
            {view.discount > 0 && (
              <div>
                <dt>{S.pos.ticket.billDiscount}</dt>
                <dd className="pos-bill-money">−{formatCentavos(view.discount)}</dd>
              </div>
            )}
            <div className="pos-bill-half">
              <dt>{S.pos.ticket.billSubtotal}</dt>
              <dd className="pos-bill-money">{formatCentavos(view.subtotal)}</dd>
            </div>
            <div className="pos-bill-half">
              <dt>{S.pos.ticket.billTax}</dt>
              <dd className="pos-bill-money">{formatCentavos(view.tax)}</dd>
            </div>
            <div className="pos-bill-total">
              <dt>{S.pos.ticket.billTotal}</dt>
              <dd className="pos-bill-money" data-testid="closed-total">
                {formatCentavos(view.total)}
              </dd>
            </div>
            {owed !== null && (
              <div className="pos-bill-due is-owed">
                <dt>{T.closedDueRow}</dt>
                <dd className="pos-bill-money" data-testid="closed-due-amount">
                  {formatCentavos(owed.due)}
                </dd>
              </div>
            )}
            {after !== null && (
              <>
                <div>
                  <dt>
                    {after.review ? S.pos.refund.billRefundedReview : S.pos.refund.billRefunded}
                  </dt>
                  <dd className="pos-bill-money" data-testid="closed-refunded">
                    {after.refunded > 0 ? '−' : ''}
                    {formatCentavos(after.refunded)}
                  </dd>
                </div>
                <div className="pos-bill-due">
                  <dt>{S.pos.refund.billNow}</dt>
                  <dd className="pos-bill-money" data-testid="closed-total-now">
                    {formatCentavos(after.now)}
                  </dd>
                </div>
                {allBack && (
                  <div>
                    <dt data-testid="closed-all-back">{S.pos.wholeRefund.allBack}</dt>
                  </div>
                )}
              </>
            )}
          </dl>
          <PaymentsStrip
            order={order}
            names={names}
            detail
            onFixChange={mayReprint ? onFixChange : undefined}
            // #1829: for a person who may take payments, as Reimprimir and Devolver
            onChangeMethod={mayReprint ? onChangeMethod : undefined}
          />
        </div>
      </div>
      {note !== null && (
        <p
          className={note.bad ? 'pos-receipt-note is-bad' : 'pos-receipt-note'}
          role={note.bad ? 'alert' : 'status'}
          data-testid="reprint-note"
        >
          {note.text}
        </p>
      )}
      {remakeNote !== null && (
        <p
          className={remakeNote.bad ? 'pos-receipt-note is-bad' : 'pos-receipt-note'}
          role={remakeNote.bad ? 'alert' : 'status'}
          data-testid="remake-note"
        >
          {remakeNote.text}
        </p>
      )}
      <div className="pos-closed-actions">
        {undoPayment !== null && (
          <UndoOnSheet
            paymentId={undoPayment}
            onUndone={() => {
              // The account is open again: the order screen replaces this one.
            }}
          />
        )}
        {onSame !== undefined && pos !== null && hasPermission(pos.permissions, 'pos.sell') && (
          <button
            type="button"
            className="btn btn-primary btn-pos"
            data-testid="order-same-button"
            onClick={onSame}
          >
            {S.pos.same.button}
          </button>
        )}
        {mayReprint && (
          <button
            type="button"
            className="btn btn-outline btn-pos"
            disabled={busy}
            onClick={reprint}
          >
            {S.pos.floor.reprint}
          </button>
        )}
        {mayRefundWhole && (
          <button
            type="button"
            className="btn btn-outline btn-pos"
            data-testid="refund-whole-button"
            onClick={onRefundWhole}
          >
            {S.pos.wholeRefund.button}
          </button>
        )}
        {mayRefund && (
          <button
            type="button"
            className="btn btn-outline btn-pos"
            data-testid="refund-dish-button"
            onClick={onRefund}
          >
            {S.pos.refund.button}
          </button>
        )}
        {/* TM-2322: a guest asks for a factura after the table closed: no reopen, no PIN. */}
        {walkout === null && <ClosedFactura order={order} />}
        {pos !== null && !allBack && (
          <button type="button" className="btn btn-outline btn-pos" onClick={onReopen}>
            {T.button}
          </button>
        )}
      </div>
    </section>
  );
}
