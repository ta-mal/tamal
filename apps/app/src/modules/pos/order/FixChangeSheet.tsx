import type { Payment } from '@tamal/api-client';
import { useCallback, useId, useState } from 'react';
import type { FixChangeInput } from '../../../local/orderStore';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import '../pay.css';
import { parsePesos } from '../pay/pesos';
import { messageOf } from '../useOrderActions';
import { useManagerPin } from './useManagerPin';

interface Props {
  folio: string;
  /** The cash payment whose change is corrected. */
  payment: Payment;
  /**
   * The change the payment's standing correction says was given, or null when it has none: a new
   * correction replaces it (the latest stands), so typing the full change undoes it.
   */
  given: number | null;
  authority: Authority;
  /**
   * The person at the screen took this payment and may record cash (`pos.cash_movement`): the
   * correction is tried with no PIN first; the tablet says when it needs a manager's.
   */
  mayAlone: boolean;
  /** Saves the correction; rejects with what the person is told. The PIN is spent by then. */
  onConfirm: (input: Omit<FixChangeInput, 'paymentId'>) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.changeFix;

/** What the guest handed over: the payment's `tendered`, else what it adds up to. */
const paidOf = (payment: Payment): number =>
  payment.tendered ?? payment.amount + (payment.tip ?? 0) + (payment.change ?? 0);

/**
 * "Corregir cambio" on a paid cash sale (#1810, proposed, recommended default "corregir-cambio"):
 * how much change the cashier really gave. Less than due: either she gave the rest since ("Ya se
 * los di": nothing is recorded, the drawer already expects that cash out) or the guest left
 * ("El cliente se fue": it is recorded). More than due: "Guardar". The person who took the
 * payment records it with no PIN; anyone else, or a correction the tablet cannot allow alone, asks
 * a manager's PIN (`pos.reopen`) on the pad. No drawer figure is shown (a cashier counts blind).
 */
export function FixChangeSheet({
  folio,
  payment,
  given: standing,
  authority,
  mayAlone,
  onConfirm,
  onClose,
}: Props) {
  const amountId = useId();
  const due = payment.change ?? 0;
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needManager, setNeedManager] = useState(!mayAlone);
  const given = parsePesos(text);
  const gap = given === null ? null : due - given;
  // what is left to save: a shortfall the guest left with, or too much given; with a correction
  // standing, any other amount replaces it (the full change undoes it)
  const recording = given !== null && (standing === null ? gap !== 0 : given !== standing);
  // with a correction standing, "Ya se los di" would leave it as it is: the cashier types the
  // change the guest got in all, and saves
  const undo = standing !== null && gap === 0 && recording;

  const confirm = useCallback(
    async (who: { id: string }, keys: NonNullable<FixChangeInput['authorizer']>['keys']) => {
      if (given === null) return;
      await onConfirm({ changeGiven: given, authorizer: { staffId: who.id, keys } });
      onClose();
    },
    [onConfirm, given, onClose],
  );
  const pin = useManagerPin(authority, authority.reopeners, needManager && recording, confirm);

  const save = () => {
    if (given === null || busy || !recording) return;
    if (needManager) return;
    setBusy(true);
    setError(null);
    onConfirm({ changeGiven: given }).then(
      () => {
        onClose();
      },
      (failure: unknown) => {
        setBusy(false);
        if ((failure as { code?: unknown } | null)?.code === 'authorization_needed') {
          // the tablet cannot allow it alone (another drawer, a closed shift): a manager's PIN
          setNeedManager(true);
        } else {
          setError(messageOf(failure));
        }
      },
    );
  };

  return (
    <Sheet onClose={onClose} title={T.title} subtitle={T.subtitle(folio)}>
      <div className="pos-item-form pos-void" data-testid="fix-change-sheet">
        <p className="notice" data-testid="fix-change-paid">
          {T.paid(formatCentavos(paidOf(payment)), formatCentavos(due))}
        </p>
        {standing !== null && (
          <p className="notice" data-testid="fix-change-standing">
            {T.fixed(formatCentavos(standing))}
          </p>
        )}
        <div className="pos-group">
          <label className="pos-label" htmlFor={amountId}>
            {T.amount}
          </label>
          <span className="pos-money">
            <span aria-hidden="true">$</span>
            <input
              id={amountId}
              className="pos-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              autoFocus
              value={text}
              disabled={busy || pin.busy}
              onChange={(event) => {
                setText(event.target.value);
                setError(null);
              }}
            />
          </span>
        </div>
        {gap !== null && (
          <p
            className={gap === 0 ? 'notice' : 'pos-ticket-error'}
            role="status"
            data-testid="fix-change-note"
          >
            {gap > 0
              ? T.missing(formatCentavos(gap))
              : gap < 0
                ? T.tooMuch(formatCentavos(-gap))
                : T.right}
          </p>
        )}
        {error !== null && (
          <p className="pos-ticket-error" role="alert">
            <span>{error}</span>
          </p>
        )}
        {gap !== null && gap > 0 && (
          <div className="pos-closed-actions">
            {standing === null && (
              <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
                {T.alreadyGave}
              </button>
            )}
            {!needManager && recording && (
              <button
                type="button"
                className="btn btn-primary btn-pos"
                disabled={busy}
                onClick={save}
              >
                {T.guestLeft}
              </button>
            )}
          </div>
        )}
        {gap !== null && (gap < 0 || undo) && recording && !needManager && (
          <div className="pos-closed-actions">
            <button
              type="button"
              className="btn btn-primary btn-pos"
              disabled={busy}
              onClick={save}
            >
              {T.save}
            </button>
          </div>
        )}
        {recording && needManager && (
          <>
            <p className="notice" role="note" data-testid="fix-change-manager">
              {T.needManager}
            </p>
            {authority.reopeners.length === 0 ? (
              <p className="pos-ticket-error" role="alert">
                <span>{T.noManagers}</span>
              </p>
            ) : (
              <>
                {authority.reopeners.length > 1 && (
                  <div className="pos-group" role="radiogroup" aria-labelledby="fix-change-who">
                    <span className="pos-label" id="fix-change-who">
                      {T.who}
                    </span>
                    <div className="pos-quick">
                      {authority.reopeners.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          role="radio"
                          aria-checked={pin.manager?.id === p.id}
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
                <section className="pos-void-pad" aria-label={T.who} data-ready={pin.ready}>
                  <PinPad
                    length={pin.manager?.pin?.digits ?? 4}
                    typed={pin.typed}
                    disabled={!pin.ready || pin.busy || pin.waitMs > 0}
                    shake={pin.shake}
                    message={
                      pin.busy
                        ? S.lock.checking
                        : pin.ready
                          ? (pin.message ?? T.typePin(pin.pickedName))
                          : T.who
                    }
                    wait={
                      pin.waitMs > 0 && pin.manager !== null
                        ? { caption: S.lock.waitFor(pin.pickedName), time: clock(pin.waitMs) }
                        : null
                    }
                    onDigit={pin.onDigit}
                    onErase={pin.onErase}
                  />
                </section>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
