import { useCallback, useEffect, useState } from 'react';
import type { ReopenOrderInput } from '../../../local/orderStore';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { clearUndo } from '../undoOffer';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';

interface Props {
  folio: string;
  authority: Authority;
  /** Saves the reopen; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: ReopenOrderInput) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.reopenSheet;
// DECISION (proposed, 2026-12-14, #803): a reopen note is at most 200 characters.
const NOTE_MAX = 200;

/**
 * Reopening a closed check (#727): why, and a manager's PIN (`pos.reopen`). Like the void sheet,
 * the PIN is typed on the pad, checked on the tablet and turned into one proof for this reopen;
 * the digits are zeroed right after and never shown, logged or kept.
 */
export function ReopenSheet({ folio, authority, onConfirm, onClose }: Props) {
  // A manager is reopening the check: the cashier's 10-second "Deshacer cobro" is moot, and its
  // toast would sit over this sheet's answers and keypad.
  useEffect(() => {
    clearUndo();
  }, []);
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const confirm = useCallback(
    async (who: { id: string }, keys: ReopenOrderInput['authorizer']['keys']) => {
      if (reason === null) return;
      await onConfirm({
        reasonCode: reason,
        note: note.trim() === '' ? null : note.trim(),
        authorizer: { staffId: who.id, keys },
      });
    },
    [onConfirm, reason, note],
  );
  const pin = useManagerPin(authority, authority.reopeners, reason !== null, confirm);
  const { manager, ready, waitMs } = pin;

  return (
    <Sheet onClose={onClose} title={T.title(folio)} subtitle={T.subtitle}>
      <div className="pos-item-form pos-void">
        {authority.reopeners.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="reopen-reason">
              <span className="pos-label" id="reopen-reason">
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
              <label className="pos-label" htmlFor="reopen-note">
                {T.note}
              </label>
              <input
                id="reopen-note"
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
            <div className="pos-group" role="radiogroup" aria-labelledby="reopen-who">
              <span className="pos-label" id="reopen-who">
                {T.who}
              </span>
              <div className="pos-quick">
                {authority.reopeners.map((p) => (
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
