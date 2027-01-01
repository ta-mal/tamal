import { useCallback, useState } from 'react';
import { PosError, type CancelOrderInput } from '../../../local/orderStore';
import type { VoidInfo } from '../../../local/queries';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { messageOf } from '../useOrderActions';
import { useManagerPin } from './useManagerPin';

interface Props {
  folio: string;
  /** True when no station got a dish and nobody paid: one tap, no PIN (contract 5.7). */
  free: boolean;
  /**
   * TM-2138 (proposed): a take-out still held from the kitchen ("Programado"), nobody paid: no
   * station has a dish, so the reason tap cancels it with no PIN and no "was it made". Read on
   * every render (the screen's clock ticks): once it fires the sheet asks for the PIN.
   */
  held?: boolean;
  /** True when a station has a dish of the check: "was it made" is asked once (#1036). */
  dishesSent: boolean;
  /** True when the check ever took a payment (a reversed one included): the sheet says so. */
  hadPayment: boolean;
  authority: Authority;
  reasons: VoidInfo['reasons'];
  /** Saves the cancel; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: CancelOrderInput) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.cancelSheet;
// DECISION (proposed, 2026-12-16, #168): a cancel note is at most 200 characters, like a reopen's.
const NOTE_MAX = 200;
/** The reason an order nothing came of is recorded with (no list to pick from). */
const MISTAKE = 'opened_by_mistake';

/**
 * Cancelling a whole check (#168). An order nothing came of (no dish sent, no payment) is
 * cancelled with one tap. Otherwise: why, an optional note and a manager's PIN, typed on the
 * pad, checked on the tablet and turned into one proof; the digits are zeroed right after and
 * never shown or kept.
 */
export function CancelOrderSheet({
  folio,
  free,
  held: heldNow = false,
  dishesSent,
  hadPayment,
  authority,
  reasons,
  onConfirm,
  onClose,
}: Props) {
  // TM-2138: the store checks the hold again when it saves; a refusal (it fired meanwhile)
  // leaves the PIN flow for good, even if the screen's clock has not caught up yet.
  const [heldFailed, setHeldFailed] = useState(false);
  const held = heldNow && !heldFailed && !free;
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  // #1036: asked once for the whole check, like a single void asks it for its dish.
  const [prepared, setPrepared] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const confirm = useCallback(
    async (who: { id: string }, keys: NonNullable<CancelOrderInput['authorizer']>['keys']) => {
      if (reason === null || (dishesSent && prepared === null)) return;
      await onConfirm({
        reasonCode: reason,
        note: note.trim() === '' ? null : note.trim(),
        ...(dishesSent && prepared !== null ? { wasPrepared: prepared } : {}),
        authorizer: { staffId: who.id, keys },
      });
    },
    [onConfirm, reason, note, prepared, dishesSent],
  );
  const pin = useManagerPin(
    authority,
    authority.managers,
    !free && !held && reason !== null && (!dishesSent || prepared !== null),
    confirm,
  );
  const { manager, ready, waitMs } = pin;

  if (held) {
    const cancelHeld = (code: string) => {
      setReason(code);
      setSaving(true);
      setFailure(null);
      onConfirm({ reasonCode: code, note: null, held: true }).catch((error: unknown) => {
        setFailure(messageOf(error));
        // Fired (or paid) meanwhile: the manager's PIN takes over, the reason stays chosen.
        if (
          error instanceof PosError &&
          (error.code === 'kitchen_released' || error.code === 'authorization_needed')
        ) {
          setHeldFailed(true);
        }
        setSaving(false);
      });
    };
    return (
      <Sheet onClose={onClose} title={T.title(folio)} subtitle={T.heldBody}>
        <div className="pos-item-form pos-void">
          {failure !== null && (
            <p className="pos-ticket-error" role="alert">
              <span>{failure}</span>
            </p>
          )}
          {reasons.length === 0 ? (
            <p className="pos-ticket-error" role="alert">
              <span>{S.pos.voidSheet.noReasons}</span>
            </p>
          ) : (
            <div className="pos-group" role="radiogroup" aria-labelledby="cancel-reason">
              <span className="pos-label" id="cancel-reason">
                {T.reason}
              </span>
              <div className="pos-quick">
                {reasons.map((r) => (
                  <button
                    key={r.code}
                    type="button"
                    role="radio"
                    aria-checked={reason === r.code}
                    className="pos-chip"
                    disabled={saving}
                    onClick={() => {
                      cancelHeld(r.code);
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
            {T.keep}
          </button>
        </div>
      </Sheet>
    );
  }

  if (free) {
    return (
      <Sheet onClose={onClose} title={T.title(folio)} subtitle={T.freeBody}>
        <div className="pos-item-form">
          {failure !== null && (
            <p className="pos-ticket-error" role="alert">
              <span>{failure}</span>
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary btn-pos"
            disabled={saving}
            onClick={() => {
              setSaving(true);
              onConfirm({ reasonCode: MISTAKE, note: null }).catch((error: unknown) => {
                setFailure(messageOf(error));
                setSaving(false);
              });
            }}
          >
            {T.confirmFree}
          </button>
          <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
            {T.keep}
          </button>
        </div>
      </Sheet>
    );
  }

  const blocker =
    authority.managers.length === 0
      ? T.noManagers
      : reasons.length === 0
        ? S.pos.voidSheet.noReasons
        : null;

  return (
    <Sheet
      onClose={onClose}
      title={T.title(folio)}
      subtitle={dishesSent ? T.subtitle : hadPayment ? T.subtitlePaid : T.subtitleVoided}
    >
      <div className="pos-item-form pos-void">
        {failure !== null && (
          <p className="pos-ticket-error" role="alert">
            <span>{failure}</span>
          </p>
        )}
        {blocker !== null ? (
          <p className="pos-ticket-error" role="alert">
            <span>{blocker}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="cancel-reason">
              <span className="pos-label" id="cancel-reason">
                {T.reason}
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
            {dishesSent && (
              <div className="pos-group" role="radiogroup" aria-labelledby="cancel-prepared">
                <span className="pos-label" id="cancel-prepared">
                  {T.prepared}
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
                      {yes ? T.preparedYes : T.preparedNo}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="pos-group">
              <label className="pos-label" htmlFor="cancel-note">
                {T.note}
              </label>
              <input
                id="cancel-note"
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
            <div className="pos-group" role="radiogroup" aria-labelledby="cancel-who">
              <span className="pos-label" id="cancel-who">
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
