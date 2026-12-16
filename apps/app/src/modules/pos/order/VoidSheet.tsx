import type { OrderLine } from '@tamal/api-client';
import { useCallback, useState } from 'react';
import type { VoidInfo } from '../../../local/queries';
import type { VoidDishInput } from '../../../local/orderStore';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';

interface Props {
  line: OrderLine;
  authority: Authority;
  reasons: VoidInfo['reasons'];
  /** Saves the void; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: VoidDishInput) => Promise<void>;
  onClose: () => void;
}

// DECISION (proposed, 2026-12-16, #168): a void note is at most 200 characters, like a reopen's.
const NOTE_MAX = 200;

/**
 * Voiding a dish the kitchen already has (#168): why, whether it was made (waste), and a
 * manager's PIN. The PIN is typed on the pad, checked on the tablet and turned into one proof
 * for this void; the digits are zeroed right after and never shown or kept.
 */
export function VoidSheet({ line, authority, reasons, onConfirm, onClose }: Props) {
  const [reason, setReason] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<boolean | null>(null);
  const [note, setNote] = useState('');

  const confirm = useCallback(
    async (who: { id: string }, keys: VoidDishInput['authorizer']['keys']) => {
      if (reason === null || prepared === null) return;
      await onConfirm({
        reasonCode: reason,
        note: note.trim() === '' ? null : note.trim(),
        wasPrepared: prepared,
        authorizer: { staffId: who.id, keys },
      });
    },
    [onConfirm, prepared, reason, note],
  );
  const pin = useManagerPin(
    authority,
    authority.managers,
    reason !== null && prepared !== null,
    confirm,
  );
  const { manager, ready, waitMs } = pin;

  const blocker =
    authority.managers.length === 0
      ? S.pos.voidSheet.noManagers
      : reasons.length === 0
        ? S.pos.voidSheet.noReasons
        : null;

  return (
    <Sheet
      onClose={onClose}
      title={S.pos.voidSheet.title(line.name)}
      subtitle={S.pos.voidSheet.subtitle}
    >
      <div className="pos-item-form pos-void">
        {blocker !== null ? (
          <p className="pos-ticket-error" role="alert">
            <span>{blocker}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="void-reason">
              <span className="pos-label" id="void-reason">
                {S.pos.voidSheet.reason}
              </span>
              <div className="pos-quick">
                {reasons.map((r) => (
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
            <div className="pos-group" role="radiogroup" aria-labelledby="void-prepared">
              <span className="pos-label" id="void-prepared">
                {S.pos.voidSheet.prepared}
              </span>
              <div className="pos-quick pos-void-prepared">
                {([true, false] as const).map((yes) => (
                  <button
                    key={String(yes)}
                    type="button"
                    role="radio"
                    aria-checked={prepared === yes}
                    className="pos-chip"
                    onClick={() => {
                      setPrepared(yes);
                    }}
                  >
                    {yes ? S.pos.voidSheet.preparedYes : S.pos.voidSheet.preparedNo}
                  </button>
                ))}
              </div>
            </div>
            <div className="pos-group">
              <label className="pos-label" htmlFor="void-note">
                {S.pos.voidSheet.note}
              </label>
              <input
                id="void-note"
                className="pos-input"
                type="text"
                value={note}
                maxLength={NOTE_MAX}
                placeholder={S.pos.voidSheet.notePlaceholder}
                autoComplete="off"
                enterKeyHint="done"
                disabled={pin.busy}
                onChange={(event) => {
                  setNote(event.target.value);
                }}
              />
            </div>
            <div className="pos-group" role="radiogroup" aria-labelledby="void-who">
              <span className="pos-label" id="void-who">
                {S.pos.voidSheet.who}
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
            <section className="pos-void-pad" aria-label={S.pos.voidSheet.who} data-ready={ready}>
              <PinPad
                length={manager?.pin?.digits ?? 4}
                typed={pin.typed}
                disabled={!ready || pin.busy || waitMs > 0}
                shake={pin.shake}
                message={
                  pin.busy
                    ? S.lock.checking
                    : ready
                      ? (pin.message ?? S.pos.voidSheet.typePin(manager?.display_name ?? ''))
                      : S.pos.voidSheet.choose
                }
                wait={
                  waitMs > 0 && manager !== null
                    ? { caption: S.lock.wait(manager.display_name), time: clock(waitMs) }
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
