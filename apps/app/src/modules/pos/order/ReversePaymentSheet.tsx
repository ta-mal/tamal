import { useCallback, useState } from 'react';
import type { ReversePaymentInput } from '../../../local/orderStore';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';
import type { TipPaidOut } from './useTipPaidOut';

interface Props {
  folio: string;
  /** What is being reversed, in words: "Efectivo $40.00". */
  what: string;
  authority: Authority;
  /**
   * #1592: the payment's tip a payout already paid a waiter (`useTipPaidOut`), said before the
   * PIN; null when none did.
   */
  tipPaidOut?: TipPaidOut | null;
  /** Saves the reversal; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: ReversePaymentInput) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.reversePayment;
// DECISION (proposed, 2026-12-14, #803): a reversal note is at most 200 characters.
const NOTE_MAX = 200;

/**
 * Reversing one payment (#803): why, and the PIN of a manager who may void (`pos.void`). Like
 * the reopen sheet, the PIN is typed on the pad, checked on the tablet and turned into one proof
 * for this reversal; the digits are zeroed right after and never shown, logged or kept.
 */
export function ReversePaymentSheet({
  folio,
  what,
  authority,
  tipPaidOut = null,
  onConfirm,
  onClose,
}: Props) {
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const confirm = useCallback(
    async (who: { id: string }, keys: ReversePaymentInput['authorizer']['keys']) => {
      if (reason === null) return;
      await onConfirm({
        reasonCode: reason,
        note: note.trim() === '' ? null : note.trim(),
        authorizer: { staffId: who.id, keys },
      });
    },
    [onConfirm, reason, note],
  );
  const pin = useManagerPin(authority, authority.managers, reason !== null, confirm);
  const { manager, ready, waitMs } = pin;

  return (
    <Sheet onClose={onClose} title={T.title(folio, what)} subtitle={T.subtitle}>
      <div className="pos-item-form pos-void">
        {/* #1592 (proposed, "pagada-sin-ganar"): the tip already left the drawer for a waiter */}
        {tipPaidOut !== null && (
          <p className="notice" role="note" data-testid="reverse-tip-paid-out">
            {T.tipPaidOut(formatCentavos(tipPaidOut.tip), tipPaidOut.name ?? T.unknownWaiter)}
          </p>
        )}
        {authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="reverse-reason">
              <span className="pos-label" id="reverse-reason">
                {T.reason}
              </span>
              <div className="pos-quick">
                {T.reasons.map((r) => (
                  <button
                    key={r.code}
                    type="button"
                    role="radio"
                    aria-checked={reason === r.code}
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
            <div className="pos-group">
              <label className="pos-label" htmlFor="reverse-note">
                {T.note}
              </label>
              <input
                id="reverse-note"
                className="pos-input"
                type="text"
                value={note}
                maxLength={NOTE_MAX}
                placeholder={T.notePlaceholder}
                autoComplete="off"
                enterKeyHint="done"
                disabled={pin.busy}
                onChange={(event) => {
                  setNote(event.target.value);
                }}
              />
            </div>
            <div className="pos-group" role="radiogroup" aria-labelledby="reverse-who">
              <span className="pos-label" id="reverse-who">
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
