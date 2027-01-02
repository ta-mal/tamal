import type { Centavos } from '@tamal/api-client';
import { useCallback, useState } from 'react';
import { WALKOUT_NOTE_MAX } from '../../../local/orderDocs';
import type { WalkOutInput } from '../../../local/orderStore';
import { approverMode, type Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';

interface Props {
  /** "Mesa 1", or the folio of a bill with no table. */
  where: string;
  /** What the bill still owes: what the guest left without paying. */
  due: Centavos;
  /** What its standing payments already collected (a sale). */
  paid: Centavos;
  /** A live dish nobody sent (held or not): said first, and no PIN is asked (#1994 round 1). */
  unsent: boolean;
  authority: Authority;
  /** Saves the walkout; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: WalkOutInput) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.walkoutSheet;

/** What the sheet asks the store for: the note as typed (trimmed, none when blank) and the PIN. */
export function walkoutAsk(note: string, staffId: string, keys: PinKeys): WalkOutInput {
  const text = note.trim();
  return { note: text === '' ? null : text, authorizer: { staffId, keys } };
}

/**
 * #1994 (proposed, recommended default "fuga-gerente", design 08 section 5.6): "Se fue sin
 * pagar". It says what is still owed and what was paid (that stays a sale), takes an optional
 * note and a manager's PIN, asked every time, even of a manager at the tablet; the PIN's last
 * digit saves it. The picker shows only when the PIN alone cannot say who (as Anular).
 */
export function WalkoutSheet({ where, due, paid, unsent, authority, onConfirm, onClose }: Props) {
  const [note, setNote] = useState('');
  const mode = approverMode(authority.managers);
  const confirm = useCallback(
    async (who: { id: string }, keys: PinKeys) => {
      await onConfirm(walkoutAsk(note, who.id, keys));
    },
    [onConfirm, note],
  );
  const pin = useManagerPin(authority, authority.managers, !unsent, confirm, mode === 'pin');
  const { manager, ready, waitMs } = pin;
  const blocker = unsent ? T.unsent : authority.managers.length === 0 ? T.noManagers : null;

  return (
    <Sheet onClose={onClose} title={T.title(where)} subtitle={T.body}>
      <div className="pos-item-form pos-void" data-testid="walkout-sheet">
        <div className="pos-group">
          <p className="pos-label" data-testid="walkout-due">
            {T.due(formatCentavos(due))}
          </p>
          {paid > 0 && <p data-testid="walkout-paid">{T.paid(formatCentavos(paid))}</p>}
        </div>
        {blocker !== null ? (
          <p className="pos-ticket-error" role="alert" data-testid="walkout-blocked">
            <span>{blocker}</span>
          </p>
        ) : (
          <>
            <div className="pos-group">
              <label className="pos-label" htmlFor="walkout-note">
                {T.note}
              </label>
              <input
                id="walkout-note"
                className="pos-input"
                type="text"
                value={note}
                maxLength={WALKOUT_NOTE_MAX}
                placeholder={T.notePlaceholder}
                autoComplete="off"
                enterKeyHint="done"
                disabled={pin.busy}
                onChange={(event) => {
                  setNote(event.target.value);
                }}
              />
            </div>
            {mode === 'pick' && (
              <div className="pos-group" role="radiogroup" aria-labelledby="walkout-who">
                <span className="pos-label" id="walkout-who">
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
                      : T.choose
                }
                wait={
                  waitMs > 0
                    ? {
                        caption:
                          pin.pickedName === ''
                            ? S.pos.voidSheet.waitAny
                            : S.lock.wait(pin.pickedName),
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
