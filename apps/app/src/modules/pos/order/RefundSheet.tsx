import type { Order, Payment } from '@tamal/api-client';
import { useCallback, useMemo, useState } from 'react';
import {
  paymentLeft,
  refundableLines,
  refundAmount,
  standingRefunds,
} from '../../../local/dishRefund';
import type { RefundDishInput } from '../../../local/orderStore';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import {
  byCheck,
  dishWhere,
  otherCheckQuestion,
  paymentWhere,
  preselectedPayment,
} from './refundChecks';
import { useManagerPin } from './useManagerPin';
import { useTipPaidOut } from './useTipPaidOut';

interface Props {
  order: Order;
  authority: Authority;
  /** Saves the refund; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: RefundDishInput) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.refund;
const METHODS: Readonly<Record<string, string>> = S.pos.reversePayment.methods;
/** Most "¿Cuántos?" chips a line shows; a bigger line is refunded a few at a time. */
const CHIPS_MAX = 12;

type How = 'card' | 'cash' | 'other';
const howOf = (payment: Payment): How =>
  payment.method === 'card' ? 'card' : payment.method === 'cash' ? 'cash' : 'other';
const methodName = (payment: Payment): string => METHODS[payment.method] ?? payment.method;

/** The payments that still have something to give back, oldest first. */
function livePayments(order: Order): Payment[] {
  return (order.payments ?? [])
    .filter((p) => p.reversal == null && paymentLeft(order, p.id) > 0)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
}

const chipText = (payment: Payment): string =>
  T.paymentChip(methodName(payment), formatCentavos(payment.amount));

/**
 * "Devolver un platillo" on a closed bill (#1679, proposed, recommended default
 * "devolver-platillo"): the dish (a tap takes one unit; "¿Cuántos?" only when more than one is
 * left), why, the payment the money goes back on (asked only with two or more), and one manager's
 * PIN. The bill stays closed. The tablet only writes it down: the panel after saving says what to
 * do with the card terminal or the drawer. No drawer figure is ever shown (a cashier counts blind).
 * #2019: on a bill split into checks each dish says its seat and check and each payment its
 * check; a dish preselects its own check's payment, and another check's payment asks first.
 */
export function RefundSheet({ order, authority, onConfirm, onClose }: Props) {
  const lines = useMemo(() => {
    const byId = new Map((order.lines ?? []).map((l) => [l.id, l]));
    return byCheck(order, refundableLines(order)).flatMap((r) => {
      const line = byId.get(r.lineId);
      return line === undefined ? [] : [{ ...r, name: line.name, where: dishWhere(order, line) }];
    });
  }, [order]);
  const payments = useMemo(() => livePayments(order), [order]);
  const [chosen, setChosen] = useState<Readonly<Record<string, number>>>({});
  const [reason, setReason] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [withTip, setWithTip] = useState(false);
  const [agreed, setAgreed] = useState<string | null>(null);
  const [done, setDone] = useState<{ total: number; payment: Payment } | null>(null);

  const chosenIds = useMemo(() => Object.keys(chosen), [chosen]);
  const payment =
    payments.find((p) => p.id === paymentId) ?? preselectedPayment(order, payments, chosenIds);
  const question = otherCheckQuestion(order, payments, payment, chosenIds, chipText);
  const asking = question !== null && question.key !== agreed;
  const items = useMemo(
    () =>
      lines.flatMap((l) => {
        const units = chosen[l.lineId];
        if (units === undefined) return [];
        return [{ lineId: l.lineId, qty: l.whole ? l.qtyLeft : String(units) }];
      }),
    [lines, chosen],
  );
  const amount = items.length === 0 ? null : refundAmount(order, items);
  const tipBack = standingRefunds(order).some(
    (r) => r.data.payment_id === payment?.id && r.data.tip > 0,
  );
  const tipAvailable = payment !== null && (payment.tip ?? 0) > 0 && !tipBack;
  const tip = withTip && tipAvailable ? (payment.tip ?? 0) : 0;
  const total = amount === null ? null : amount + tip;
  const over = total !== null && payment !== null && total > paymentLeft(order, payment.id);
  const tipPaidOut = useTipPaidOut(order, tipAvailable ? payment.id : null);
  const formReady =
    items.length > 0 && reason !== null && payment !== null && total !== null && !over && !asking;

  const confirm = useCallback(
    async (who: { id: string }, keys: RefundDishInput['authorizer']['keys']) => {
      if (!formReady) return;
      await onConfirm({
        paymentId: payment.id,
        items,
        withTip: tip > 0,
        reasonCode: reason,
        note: null,
        authorizer: { staffId: who.id, keys },
      });
      setDone({ total, payment });
    },
    [onConfirm, formReady, payment, items, tip, reason, total],
  );
  const pin = useManagerPin(authority, authority.managers, formReady, confirm);
  const { manager, ready, waitMs } = pin;

  const pick = (lineId: string) => {
    setChosen((before) => {
      const { [lineId]: taken, ...rest } = before;
      return taken === undefined ? { ...before, [lineId]: 1 } : rest;
    });
  };

  if (done !== null) {
    // TODO: #2051 on a split bill, name the card and its check here ("de la Cuenta 2").
    const money = formatCentavos(done.total);
    const how = howOf(done.payment);
    return (
      <Sheet onClose={onClose} title={T.title(order.folio)} subtitle={T.doneTitle}>
        <div className="pos-item-form" role="status" data-testid="refund-done">
          <p className="notice">
            {how === 'card'
              ? T.doneCard(money)
              : how === 'cash'
                ? T.doneCash(money)
                : T.doneOther(money, methodName(done.payment))}
          </p>
          <button
            type="button"
            className="btn btn-primary btn-pos"
            data-testid="refund-listo"
            onClick={onClose}
          >
            {T.done}
          </button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet onClose={onClose} title={T.title(order.folio)} subtitle={T.subtitle}>
      <div className="pos-item-form pos-void">
        {authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="group" aria-labelledby="refund-dish">
              <span className="pos-label" id="refund-dish">
                {T.dishes}
              </span>
              <div className="pos-quick">
                {lines.map((l) => (
                  <button
                    key={l.lineId}
                    type="button"
                    className={l.where === null ? 'pos-chip' : 'pos-chip pos-chip-two'}
                    aria-pressed={chosen[l.lineId] !== undefined}
                    disabled={pin.busy}
                    data-testid="refund-dish"
                    onClick={() => {
                      pick(l.lineId);
                    }}
                  >
                    {l.name}
                    {l.unitsLeft > 1 && !l.whole ? ` ×${String(l.unitsLeft)}` : ''}
                    {l.where !== null && <small>{l.where}</small>}
                  </button>
                ))}
              </div>
            </div>
            {lines
              .filter((l) => chosen[l.lineId] !== undefined && l.unitsLeft > 1 && !l.whole)
              .map((l) => (
                <div
                  className="pos-group"
                  role="radiogroup"
                  aria-label={`${T.howMany} ${l.name}`}
                  key={l.lineId}
                >
                  <span className="pos-label">{`${T.howMany} ${l.name}`}</span>
                  <div className="pos-quick">
                    {Array.from({ length: Math.min(l.unitsLeft, CHIPS_MAX) }, (_, i) => i + 1).map(
                      (n) => (
                        <button
                          key={n}
                          type="button"
                          role="radio"
                          aria-checked={chosen[l.lineId] === n}
                          disabled={pin.busy}
                          className="pos-chip"
                          onClick={() => {
                            setChosen((before) => ({ ...before, [l.lineId]: n }));
                          }}
                        >
                          {n}
                        </button>
                      ),
                    )}
                  </div>
                </div>
              ))}
            <div className="pos-group" role="radiogroup" aria-labelledby="refund-reason">
              <span className="pos-label" id="refund-reason">
                {T.reason}
              </span>
              <div className="pos-quick">
                {T.reasons.map((r) => (
                  <button
                    key={r.code}
                    type="button"
                    role="radio"
                    aria-checked={reason === r.code}
                    disabled={pin.busy}
                    className="pos-chip"
                    onClick={() => {
                      setReason(r.code);
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
            {payments.length > 1 && (
              <div className="pos-group" role="radiogroup" aria-labelledby="refund-payment">
                <span className="pos-label" id="refund-payment">
                  {T.payment}
                </span>
                <div className="pos-quick">
                  {payments.map((p) => {
                    const where = paymentWhere(order, p);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={payment?.id === p.id}
                        disabled={pin.busy}
                        className={where === null ? 'pos-chip' : 'pos-chip pos-chip-two'}
                        onClick={() => {
                          setPaymentId(p.id);
                        }}
                      >
                        {chipText(p)}
                        {where !== null && <small>{where}</small>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {asking && (
              <div className="pos-refund-ask" role="alert" data-testid="refund-other-check">
                <p>{question.text}</p>
                <div className="pos-quick">
                  <button
                    type="button"
                    className="btn btn-primary btn-pos"
                    disabled={pin.busy}
                    onClick={() => {
                      setAgreed(question.key);
                    }}
                  >
                    {T.otherCheckYes}
                  </button>
                  {payments.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-outline btn-pos"
                      disabled={pin.busy}
                      onClick={() => {
                        setPaymentId(null);
                        setAgreed(null);
                      }}
                    >
                      {T.otherCheckChange}
                    </button>
                  )}
                </div>
              </div>
            )}
            {total !== null && payment !== null && !over && !asking && (
              <p className="notice" role="status" data-testid="refund-amount">
                {T.back(formatCentavos(total), howOf(payment), methodName(payment))}
              </p>
            )}
            {over && (
              <p className="pos-ticket-error" role="alert">
                <span>{S.pos.errors.refund_over_payment}</span>
              </p>
            )}
            {tipAvailable && (
              <div className="pos-group">
                <button
                  type="button"
                  className="pos-chip"
                  aria-pressed={withTip}
                  disabled={pin.busy}
                  data-testid="refund-tip"
                  onClick={() => {
                    setWithTip((before) => !before);
                  }}
                >
                  {T.withTip(formatCentavos(payment.tip ?? 0))}
                </button>
                {tipPaidOut !== null && (
                  <p className="notice" role="note" data-testid="refund-tip-paid-out">
                    {T.tipPaidOut(
                      formatCentavos(tipPaidOut.tip),
                      tipPaidOut.name ?? T.unknownWaiter,
                    )}
                  </p>
                )}
              </div>
            )}
            {authority.managers.length > 1 && (
              <div className="pos-group" role="radiogroup" aria-labelledby="refund-who">
                <span className="pos-label" id="refund-who">
                  {T.who}
                </span>
                <div className="pos-quick">
                  {authority.managers.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={manager?.id === p.id}
                      disabled={pin.busy}
                      className="pos-chip"
                      onClick={() => {
                        pin.setManager(p);
                      }}
                    >
                      {p.display_name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <section className="pos-void-pad" aria-label={T.who} data-ready={ready}>
              <PinPad
                length={manager?.pin?.digits ?? 4}
                typed={pin.typed}
                disabled={!ready || pin.busy || waitMs > 0}
                shake={pin.shake}
                message={
                  pin.busy
                    ? S.lock.checking
                    : ready
                      ? (pin.message ?? T.typePin(pin.pickedName))
                      : asking
                        ? T.otherCheckFirst
                        : T.choose
                }
                wait={
                  waitMs > 0 && manager !== null
                    ? { caption: S.lock.waitFor(pin.pickedName), time: clock(waitMs) }
                    : null
                }
                onDigit={pin.onDigit}
                onErase={pin.onErase}
              />
            </section>
          </>
        )}
      </div>
    </Sheet>
  );
}
