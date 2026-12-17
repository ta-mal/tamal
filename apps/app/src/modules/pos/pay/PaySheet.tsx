import { type Centavos, hasPermission, type Order, type Payment } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { usePosContext } from '../PosContext';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { localDb } from '../../../local/store';
import { readTipPresets } from '../../../local/queries';
import { type OrderCommands, useOrderCommands } from '../../../local/orderStore';
import { isBigTipOn } from '../../../local/paymentDocs';
import { activeQrCheckout, activeQrCheckouts } from '../../../local/qrPay';
import type { PinKeys } from '../../../pin/pinCrypto';
import { BigTipSheet } from './BigTipSheet';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { messageOf, printFailureText } from '../useOrderActions';
import { Icon } from '../../../ui/Icon';
import { closeSteps, type ReceiptState, type Says } from './closeSteps';
import { type Form, readDraft, tipOf, totalDue } from './draft';
import { parsePesos, pesosText } from './pesos';
import '../orderSheet.css';
import '../pay.css';

const T = S.pos.pay;
const BILLS = [50, 100, 200, 500, 1000];

interface PaySheetProps {
  order: Order;
  onClose: () => void;
}

// TODO: #1054 Cobrar ignores a check a later split dropped (its payment is not netted off, its dishes cannot be charged).
/** The checks that can still be paid: in the split, with something due. */
export function payableChecks(order: Order) {
  return order.checks.filter((check) => check.in_split !== false && check.totals.due > 0);
}

/**
 * Paying an order (#173): one payment at a time on one check, cash or card typed by hand. Each
 * payment is saved on the tablet like a dish, so it works with no network. Charging less than
 * what is due leaves the rest for another payment, which is how a bill is paid in parts or
 * with two methods. After each payment the sheet says the change to give back.
 */

// A counter pays first: what the kitchen never got is sent now, then the receipt prints.
const SAYS: Says = {
  kitchenFailed: T.kitchenFailed,
  printFailure: printFailureText,
  error: messageOf,
};

/**
 * The receipt of an order the last payment just closed: it prints once on its own, and a
 * printer that fails leaves the close as it is with a button to try again.
 */
export function ClosedNotice({ orderId, hasTable }: { orderId: string; hasTable: boolean }) {
  const commands = useOrderCommands();
  const pos = usePosContext();
  const mayPrint = pos !== null && hasPermission(pos.permissions, 'pos.pay');
  const [state, setState] = useState<ReceiptState>(mayPrint ? 'printing' : 'none');
  const started = useRef(false);
  const [kitchen, setKitchen] = useState<string | null>(null);
  // What already went: a retry redoes only the step that failed, never a receipt that came out.
  const done = useRef({ kitchen: false, receipt: false });
  const print = (run: OrderCommands) => {
    setState('printing');
    setKitchen(null);
    void closeSteps(run, orderId, mayPrint, done.current, SAYS, setKitchen).then((result) => {
      setKitchen(result.kitchen);
      setState(result.receipt);
    });
  };
  useEffect(() => {
    if (commands === null || started.current) return;
    started.current = true;
    print(commands);
  }, [commands]);
  return (
    <div className="pos-closed" data-testid="closed-notice">
      <p className="pos-closed-line">
        <Icon name="check" />
        {hasTable ? T.closed : T.closedTakeout}
      </p>
      {kitchen !== null && (
        <p className="pos-receipt-note is-bad" role="alert">
          {kitchen}
        </p>
      )}
      {state === 'printing' && (
        <p className="pos-receipt-note" role="status">
          {T.receiptPrinting}
        </p>
      )}
      {state === 'ok' && (
        <p className="pos-receipt-note" role="status">
          {T.receiptPrinted}
        </p>
      )}
      {(typeof state === 'object' || kitchen !== null) && state !== 'printing' && (
        <>
          {typeof state === 'object' && (
            <p className="pos-receipt-note is-bad" role="alert">
              {T.receiptFailed(state.failed)}
            </p>
          )}
          <button
            type="button"
            className="btn btn-outline btn-pos"
            onClick={() => {
              if (commands !== null) print(commands);
            }}
          >
            {T.receiptRetry}
          </button>
        </>
      )}
    </div>
  );
}

export function PaySheet({ order, onClose }: PaySheetProps) {
  const commands = useOrderCommands();
  const [done, setDone] = useState<{ payment: Payment; order: Order } | null>(null);
  const [round, setRound] = useState(0);
  const current = done?.order ?? order;

  if (done !== null) {
    const left = totalDue(payableChecks(done.order).map((check) => check.totals.due));
    const { payment } = done;
    return (
      <Sheet
        title={T.doneTitle}
        subtitle={formatCentavos(cappedSum([payment.amount, payment.tip ?? 0] as Centavos[]))}
        onClose={onClose}
        footer={
          <>
            {left > 0 && (
              <button
                type="button"
                className="btn btn-outline btn-pos"
                onClick={() => {
                  setDone(null);
                  setRound((n) => n + 1);
                }}
              >
                {T.payRest}
              </button>
            )}
            <button type="button" className="btn btn-primary btn-pos pos-submit" onClick={onClose}>
              {T.finish}
            </button>
          </>
        }
      >
        <div className="pos-paid" role="status">
          {payment.method === 'cash' && (payment.change ?? 0) > 0 ? (
            <p className="pos-paid-change" data-testid="change-due">
              {T.giveChange(formatCentavos(payment.change ?? 0))}
            </p>
          ) : payment.method === 'cash' ? (
            <p className="pos-paid-note">{T.exactDone}</p>
          ) : null}
          <p className="pos-paid-note" data-testid="pay-left">
            {left > 0
              ? T.remaining(formatCentavos(left))
              : // A guest's checkout still holds: the table stays open, and the cashier is told (#908).
                activeQrCheckouts(done.order, Date.now()).length > 0
                ? T.allPaidQrOpen
                : T.allPaid}
          </p>
          {done.order.status === 'closed' && (
            <ClosedNotice orderId={done.order.id} hasTable={done.order.table_id != null} />
          )}
        </div>
      </Sheet>
    );
  }

  return (
    <PayForm
      key={round}
      order={current}
      commands={commands}
      onClose={onClose}
      onDone={(payment, next) => {
        setDone({ payment, order: next });
      }}
    />
  );
}

interface PayFormProps {
  order: Order;
  commands: ReturnType<typeof useOrderCommands>;
  onClose: () => void;
  onDone: (payment: Payment, order: Order) => void;
}

function PayForm({ order, commands, onClose, onDone }: PayFormProps) {
  const formId = useId();
  const checks = useMemo(() => payableChecks(order), [order]);
  const [checkId, setCheckId] = useState(checks[0]?.id ?? '');
  const check = checks.find((each) => each.id === checkId) ?? checks[0];
  const [presets, setPresets] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const pos = usePosContext();
  const inFlight = useRef(false);
  const [shown, setShown] = useState(false);
  // #880: the check the cashier chose to charge although a guest is paying it by QR.
  const [acked, setAcked] = useState<string | null>(null);
  const [form, setForm] = useState<Form>({
    method: 'cash',
    amountText: pesosText(check?.totals.due ?? 0),
    tip: 'none',
    tipText: '',
    tenderedText: '',
    reference: '',
  });
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readTipPresets)
      .then(
        (found) => {
          if (!stopped) setPresets(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, []);

  if (check === undefined) {
    return (
      <Sheet title={T.title} onClose={onClose}>
        <p className="pos-paid-note">{T.allPaid}</p>
      </Sheet>
    );
  }
  // Warn, never block: the guest may have walked away and this tablet may be offline.
  const qrHeld = activeQrCheckout(order, check.id, Date.now()) !== null && acked !== check.id;
  const set = (patch: Partial<Form>) => {
    setForm((before) => ({ ...before, ...patch }));
    setError(null);
  };
  const draft = readDraft(form, {
    due: check.totals.due,
    total: check.totals.total,
    tipped: check.totals.tip,
  });
  const problem = draft.ok
    ? null
    : draft.problem === 'cash_short'
      ? T.problems.cash_short(formatCentavos(draft.missing ?? 0))
      : draft.problem === 'reference_bad'
        ? T.referenceBad[form.method]
        : T.problems[draft.problem];
  const amount = parsePesos(form.amountText);
  // What a tip preset is a percent of: what is being charged now (all that is due if unclear).
  const chargedNow =
    amount !== null && amount >= 1 && amount <= check.totals.due ? amount : check.totals.due;
  const need = draft.ok ? draft.charged : (amount ?? 0);

  // #858 (proposed): a tip over 30 % of the check is allowed by a person who may discount, or
  // by a manager's PIN, asked for here before the payment is saved.
  const mayAllowBigTip = pos !== null && hasPermission(pos.permissions, 'pos.discount');
  const needsManager =
    draft.ok && !mayAllowBigTip && isBigTipOn(order, { ...draft.input, checkId: check.id });

  const pay = (authorizer?: { staffId: string; keys: PinKeys }): Promise<void> => {
    if (!draft.ok || commands === null) {
      authorizer?.keys.proofKey.fill(0);
      return Promise.resolve();
    }
    // A ref, not the state: two taps in one frame both read the state before it changes, and a
    // part payment (not refused as over-due) would be saved twice.
    if (inFlight.current) {
      authorizer?.keys.proofKey.fill(0);
      return Promise.resolve();
    }
    inFlight.current = true;
    setBusy(true);
    return commands
      .pay(order.id, {
        ...draft.input,
        checkId: check.id,
        ...(authorizer === undefined ? {} : { authorizer }),
      })
      .then(
        (next) => {
          const payment = (next.payments ?? []).at(-1);
          if (payment !== undefined) onDone(payment, next);
          inFlight.current = false;
          setBusy(false);
        },
        (failure: unknown) => {
          setAsking(false);
          setError(messageOf(failure));
          inFlight.current = false;
          setBusy(false);
        },
      );
  };

  const submit = () => {
    setShown(true);
    if (qrHeld) return;
    if (!draft.ok || commands === null || inFlight.current) return;
    if (needsManager) {
      setAsking(true);
      return;
    }
    void pay();
  };

  if (asking && pos !== null) {
    return (
      <BigTipSheet
        authority={pos.authority}
        onClose={() => {
          setAsking(false);
        }}
        onApproved={(manager, keys) =>
          pay({ staffId: manager.id, keys: { proofKey: keys.proofKey.slice() } })
        }
      />
    );
  }

  const bills = BILLS.map((bill) => bill * 100).filter((cents) => cents >= need);

  return (
    <Sheet
      title={T.title}
      subtitle={T.due(formatCentavos(check.totals.due))}
      onClose={onClose}
      footer={
        <button
          type="submit"
          form={formId}
          className="btn btn-primary btn-pos pos-submit"
          aria-disabled={!draft.ok || busy}
        >
          <span>{T.confirm(formatCentavos(draft.ok ? draft.charged : need))}</span>
        </button>
      }
    >
      <form
        id={formId}
        className="pos-item-form pos-pay"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {qrHeld && (
          <div className="pos-reopened pos-qr-note" role="alert" data-testid="qr-warning">
            <span>{S.pos.qr.warn}</span>
            <button
              type="button"
              className="btn btn-outline btn-pos"
              onClick={() => {
                setAcked(check.id);
              }}
            >
              {S.pos.qr.warnGo}
            </button>
            <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
              {S.pos.qr.warnWait}
            </button>
          </div>
        )}
        {checks.length > 1 && (
          <div className="pos-group" role="group" aria-label={T.check}>
            <div className="pos-label">
              <span>{T.check}</span>
            </div>
            <div className="pos-quick">
              {checks.map((each) => (
                <button
                  key={each.id}
                  type="button"
                  className="pos-chip"
                  aria-pressed={each.id === check.id}
                  onClick={() => {
                    setCheckId(each.id);
                    set({ amountText: pesosText(each.totals.due), tip: 'none', tenderedText: '' });
                  }}
                >
                  {T.checkName(each.seq)}
                  <small>{formatCentavos(each.totals.due)}</small>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="pos-group" role="radiogroup" aria-label={T.method}>
          <div className="pos-label">
            <span>{T.method}</span>
          </div>
          <div className="pos-methods">
            {(['cash', 'card', 'transfer', 'other'] as const).map((method) => (
              <label key={method} className="pos-method">
                <input
                  type="radio"
                  name={`${formId}-method`}
                  checked={form.method === method}
                  onChange={() => {
                    // A reference belongs to its method: a card's last digits must not pass as a key.
                    set({ method, reference: '' });
                  }}
                />
                <span>{T.methodNames[method]}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-amount`}>
            <span>{T.amount}</span>
            <em>{T.amountHint}</em>
          </label>
          <div className="pos-money-row">
            <span className="pos-money">
              <span aria-hidden="true">$</span>
              <input
                id={`${formId}-amount`}
                className="pos-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={form.amountText}
                onChange={(event) => {
                  set({ amountText: event.target.value });
                }}
              />
            </span>
            <button
              type="button"
              className="pos-chip"
              onClick={() => {
                set({ amountText: pesosText(check.totals.due) });
              }}
            >
              {T.all}
            </button>
          </div>
        </div>

        <div className="pos-group" role="group" aria-label={T.tip}>
          <div className="pos-label">
            <span>{T.tip}</span>
          </div>
          <div className="pos-quick">
            <button
              type="button"
              className="pos-chip"
              aria-pressed={form.tip === 'none'}
              onClick={() => {
                set({ tip: 'none' });
              }}
            >
              {T.noTip}
            </button>
            {presets.map((percent) => (
              <button
                key={percent}
                type="button"
                className="pos-chip"
                aria-pressed={form.tip === percent}
                onClick={() => {
                  set({ tip: percent });
                }}
              >
                {`${Number(percent)}%`}
                <small>{formatCentavos(tipOf(percent, chargedNow))}</small>
              </button>
            ))}
            <button
              type="button"
              className="pos-chip"
              aria-pressed={form.tip === 'other'}
              onClick={() => {
                set({ tip: 'other' });
              }}
            >
              {T.otherTip}
            </button>
          </div>
          {form.tip === 'other' && (
            <span className="pos-money">
              <span aria-hidden="true">$</span>
              <input
                className="pos-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-label={T.tipAmount}
                value={form.tipText}
                onChange={(event) => {
                  set({ tipText: event.target.value });
                }}
              />
            </span>
          )}
        </div>

        {form.method === 'cash' ? (
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${formId}-tendered`}>
              <span>{T.tendered}</span>
              <em>{T.tenderedHint}</em>
            </label>
            <span className="pos-money">
              <span aria-hidden="true">$</span>
              <input
                id={`${formId}-tendered`}
                className="pos-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={form.tenderedText}
                onChange={(event) => {
                  set({ tenderedText: event.target.value });
                }}
              />
            </span>
            <div className="pos-quick">
              <button
                type="button"
                className="pos-chip"
                onClick={() => {
                  set({ tenderedText: '' });
                }}
              >
                {T.exact}
              </button>
              {bills.slice(0, 3).map((cents) => (
                <button
                  key={cents}
                  type="button"
                  className="pos-chip"
                  onClick={() => {
                    set({ tenderedText: pesosText(cents) });
                  }}
                >
                  {formatCentavos(cents)}
                </button>
              ))}
            </div>
            <p className="pos-change" role="status" data-testid="change-preview">
              {draft.ok ? (
                draft.change !== null && draft.change > 0 ? (
                  <>
                    {T.change} <b>{formatCentavos(draft.change)}</b>
                  </>
                ) : (
                  T.noChange
                )
              ) : null}
            </p>
          </div>
        ) : (
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${formId}-ref`}>
              <span>{T.referenceLabel[form.method]}</span>
            </label>
            <input
              id={`${formId}-ref`}
              className="pos-input"
              type="text"
              autoComplete="off"
              maxLength={form.method === 'card' ? 20 : 30}
              value={form.reference}
              onChange={(event) => {
                set({ reference: event.target.value });
              }}
            />
          </div>
        )}

        {(error !== null || (shown && problem !== null)) && (
          <p className="pos-ticket-error pos-pay-error" role="alert">
            <span>{error ?? problem}</span>
          </p>
        )}
      </form>
    </Sheet>
  );
}
