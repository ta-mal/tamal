import type { CashMovement, Order, Payment } from '@tamal/api-client';
import { chargedOf } from '@tamal/money';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { CHANGE_TO, cashBackFrom } from '../../../local/changeMethod';
import { drawerBlockOf, drawerDeciding, useTakenShift } from '../../../local/changeMethodDrawer';
import { allStandingMovements } from '../../../local/crossHandIns';
import type { ChangeMethodCommandInput } from '../../../local/orderStore';
import type { TakenMethod } from '../../../local/paymentDocs';
import { referenceFor } from '../../../local/paymentDocs';
import { readPaymentShift } from '../../../local/queries';
import { localDb, useSyncState } from '../../../local/store';
import { localWrites } from '../../../local/writes';
import { approverMode, type Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { usePosContext } from '../PosContext';
import { ChangeMethodBlocked } from './ChangeMethodBlocked';
import { paymentLabel } from './PaymentsStrip';
import { useManagerPin } from './useManagerPin';
import { useTipPaidOut } from './useTipPaidOut';

interface Props {
  order: Order;
  payment: Payment;
  authority: Authority;
  /** Staff names by id: who holds a waiter's cash. */
  names: Readonly<Record<string, string>>;
  /** Saves the change; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: ChangeMethodCommandInput) => Promise<void>;
  /** TM-2340: where this tablet is not the payment's drawer, "Reabrir cuenta" starts here. */
  onReopen?: (() => void) | undefined;
  onClose: () => void;
}

const T = S.pos.changeMethod;
const METHODS: Readonly<Record<string, string>> = S.pos.reversePayment.methods;

/** The standing cash movements this tablet holds, read again on each sync and write. */
function useMovements(): readonly CashMovement[] | null {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [movements, setMovements] = useState<readonly CashMovement[] | null>(null);
  useEffect(() => {
    let stopped = false;
    void localDb().then(async (db) => {
      const all = await allStandingMovements(db);
      if (!stopped) setMovements(all);
    });
    return () => {
      stopped = true;
    };
  }, [changes, writes]);
  return movements;
}

/**
 * The drawer this tablet pays into now (its open shift, else the location's, as a payment
 * would), read again on each sync and write: undefined while reading, null when none is open.
 */
function usePaymentDrawer(deviceId: string | null): string | null | undefined {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [drawer, setDrawer] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (deviceId === null) return;
    let stopped = false;
    void localDb().then(async (db) => {
      const shift = await readPaymentShift(db, deviceId);
      if (!stopped) setDrawer(shift?.id ?? null);
    });
    return () => {
      stopped = true;
    };
  }, [deviceId, changes, writes]);
  return drawer;
}

/**
 * "Cambiar forma de pago" on a closed bill (#1829, proposed, recommended default
 * "cambiar-forma-de-pago", waiter loop r51): the new method (a transfer also asks its tracking
 * key) and one manager's PIN, which saves it; then what to do with the money, and "Listo". The
 * bill stays closed. The PIN alone says who when every manager's PIN has one length (#1216).
 */
export function ChangeMethodSheet({
  order,
  payment,
  authority,
  names,
  onConfirm,
  onReopen,
  onClose,
}: Props) {
  const choices = CHANGE_TO.filter((m) => m !== payment.method);
  const [method, setMethod] = useState<TakenMethod | null>(null);
  const [reference, setReference] = useState('');
  const [done, setDone] = useState<TakenMethod | null>(null);
  const tipPaidOut = useTipPaidOut(order, (payment.tip ?? 0) > 0 ? payment.id : null);
  const movements = useMovements();
  const pos = usePosContext();
  // the drawer that took the money gives it back: changed only there, while its shift is open
  const drawer = usePaymentDrawer(pos?.deviceId ?? null);
  // TM-2340: decided before any method chip is shown
  const taken = useTakenShift(payment.shift_id);
  const blocked = drawerBlockOf(drawer, payment.shift_id, taken);
  const deciding = drawerDeciding(drawer, payment.shift_id, taken);
  const elsewhere = blocked;
  const mode = approverMode(authority.managers);
  const referenceOk = method === 'transfer' ? referenceFor('transfer', reference) !== null : true;
  const cardOk =
    method !== 'card' || reference.trim() === '' || referenceFor('card', reference) !== null;
  const formReady =
    method !== null &&
    referenceOk &&
    cardOk &&
    tipPaidOut === null &&
    !deciding &&
    elsewhere === null;

  const confirm = useCallback(
    async (who: { id: string }, keys: ChangeMethodCommandInput['authorizer']['keys']) => {
      if (method === null) return;
      const typed = reference.trim();
      await onConfirm({
        method,
        reference: method === 'cash' || typed === '' ? null : typed,
        authorizer: { staffId: who.id, keys },
      });
      setDone(method);
    },
    [onConfirm, method, reference],
  );
  const pin = useManagerPin(authority, authority.managers, formReady, confirm, mode === 'pin');
  const { manager, ready, waitMs } = pin;
  const what = paymentLabel(payment);

  if (done !== null) {
    const money = formatCentavos(chargedOf(payment));
    const holder =
      payment.method === 'cash' && cashBackFrom(payment, movements ?? []) === 'waiter'
        ? (names[payment.created_by] ?? T.unknownWaiter)
        : null;
    return (
      <Sheet onClose={onClose} title={T.title(order.folio, what)} subtitle={T.doneTitle}>
        <div className="pos-item-form" role="status" data-testid="change-method-done">
          <p className="notice">{T.take(money, done)}</p>
          <p className="notice">{T.back(money, payment.method, holder)}</p>
          <button
            type="button"
            className="btn btn-primary btn-pos"
            data-testid="change-method-listo"
            onClick={onClose}
          >
            {T.done}
          </button>
        </div>
      </Sheet>
    );
  }

  if (blocked !== null) {
    return (
      <ChangeMethodBlocked
        block={blocked}
        title={T.title(order.folio, what)}
        onReopen={onReopen}
        onClose={onClose}
      />
    );
  }
  if (deciding) {
    // reading where the payment was taken: nothing to pick yet
    return (
      <Sheet onClose={onClose} title={T.title(order.folio, what)} subtitle={T.subtitle}>
        {null}
      </Sheet>
    );
  }

  return (
    <Sheet onClose={onClose} title={T.title(order.folio, what)} subtitle={T.subtitle}>
      <div className="pos-item-form pos-void">
        {authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            {tipPaidOut !== null && (
              <p className="pos-ticket-error" role="alert" data-testid="change-tip-paid-out">
                <span>
                  {T.tipPaidOut(formatCentavos(tipPaidOut.tip), tipPaidOut.name ?? T.unknownWaiter)}
                </span>
              </p>
            )}
            <div className="pos-group" role="radiogroup" aria-labelledby="change-to">
              <span className="pos-label" id="change-to">
                {T.to}
              </span>
              <div className="pos-quick">
                {choices.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={method === m}
                    disabled={pin.busy}
                    className="pos-chip"
                    onClick={() => {
                      setMethod(m);
                      setReference('');
                    }}
                  >
                    {METHODS[m] ?? m}
                  </button>
                ))}
              </div>
            </div>
            {(method === 'card' || method === 'transfer') && (
              <div className="pos-group">
                <label className="pos-label" htmlFor="change-reference">
                  {method === 'card' ? T.cardReference : T.transferReference}
                </label>
                <input
                  id="change-reference"
                  className="pos-input"
                  type="text"
                  inputMode={method === 'card' ? 'numeric' : 'text'}
                  maxLength={method === 'card' ? 20 : 30}
                  value={reference}
                  autoComplete="off"
                  enterKeyHint="done"
                  disabled={pin.busy}
                  autoFocus={method === 'transfer'}
                  onChange={(event) => {
                    setReference(event.target.value);
                  }}
                />
              </div>
            )}
            {mode === 'pick' && (
              <div className="pos-group" role="radiogroup" aria-labelledby="change-who">
                <span className="pos-label" id="change-who">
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
                length={pin.padSize}
                typed={pin.typed}
                disabled={!ready || pin.busy || waitMs > 0}
                shake={pin.shake}
                message={
                  pin.busy
                    ? S.lock.checking
                    : ready
                      ? (pin.message ?? T.typePin(pin.pickedName))
                      : method === 'transfer' && !referenceOk
                        ? T.chooseTransfer
                        : mode === 'pick' && method !== null
                          ? T.chooseWho
                          : T.choose
                }
                wait={
                  waitMs > 0
                    ? {
                        caption:
                          pin.pickedName === ''
                            ? S.pos.voidSheet.waitAny
                            : S.lock.waitFor(pin.pickedName),
                        time: clock(waitMs),
                      }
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
