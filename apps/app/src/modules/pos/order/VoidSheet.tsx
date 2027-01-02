import type { OrderLine } from '@tamal/api-client';
import { useCallback, useEffect, useState } from 'react';
import { wholeUnits } from '../../../local/orderDocs';
import type { VoidInfo } from '../../../local/queries';
import { PosError, type VoidDishInput } from '../../../local/orderStore';
import { approverMode, type Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { messageOf } from '../useOrderActions';
import { useManagerPin } from './useManagerPin';

interface Props {
  line: OrderLine;
  authority: Authority;
  /** The person at the screen holds `pos.void` (#1216): no one's PIN, the second answer voids. */
  canVoid: boolean;
  /** #1280: the dish's check already holds a payment this void would leave overpaid. */
  paid: boolean;
  reasons: VoidInfo['reasons'];
  /** The dishes sold by weight: an old line that does not say asks them (#1314). */
  weightItems?: ReadonlySet<string> | undefined;
  /**
   * #2049: the instant (ms) the quick void stops being offered for this line, or null when it is
   * not offered. While it stands: no PIN, no "¿Ya se preparó?", the reason tap voids.
   */
  quickUntil?: number | null | undefined;
  /** Saves the void; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: VoidDishInput) => Promise<void>;
  onClose: () => void;
  /**
   * #1903: a sent dish that ran out ("Quitar" or "Cambiar" on its line): the reason (when the
   * location has it) and "No, no se preparó" come chosen, and every unit of it. The PIN, or the
   * one tap of a person who may void, still decides; any answer can be changed.
   */
  preset?: { reasonCode: string; prepared: boolean } | undefined;
}

// DECISION (proposed, 2026-12-16, #168): a void note is at most 200 characters, like a reopen's.
const NOTE_MAX = 200;

/**
 * Voiding a dish the kitchen already has (#168): why, whether it was made (waste), and a
 * manager's PIN. The PIN is typed on the pad, checked on the tablet and turned into one proof
 * for this void; the digits are zeroed right after and never shown or kept.
 */
export function VoidSheet({
  line,
  authority,
  canVoid: mayVoid,
  paid,
  reasons,
  weightItems,
  quickUntil = null,
  onConfirm,
  onClose,
  preset,
}: Props) {
  // #2049: when the 90 seconds pass with the sheet open, today's flow takes over.
  const [quickOn, setQuickOn] = useState(quickUntil !== null && Date.now() <= quickUntil);
  useEffect(() => {
    if (!quickOn || quickUntil === null) return;
    const timer = window.setTimeout(
      () => {
        setQuickOn(false);
      },
      Math.max(0, quickUntil - Date.now()) + 1,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [quickOn, quickUntil]);
  // The tablet's staff list can say otherwise than the screen (a role changed minutes ago): when
  // it refuses the person's own void, the sheet falls back to a manager's PIN.
  const [ownFailed, setOwnFailed] = useState(false);
  const canVoid = mayVoid && !ownFailed;
  const [reason, setReason] = useState<string | null>(() =>
    preset !== undefined && reasons.some((r) => r.code === preset.reasonCode)
      ? preset.reasonCode
      : null,
  );
  const [prepared, setPrepared] = useState<boolean | null>(preset?.prepared ?? null);
  // #1302: a line of several asks how many; the first one is chosen, so a mis-tap voids the least.
  // A discounted or manager-priced line is voided whole: the manager's proof is for that line.
  const whole = wholeUnits(line, weightItems);
  const units =
    whole !== null && whole > 1 && line.discount == null && line.price_approval == null
      ? whole
      : null;
  const asksHowMany = units !== null;
  // #1903: none of a sold-out dish is coming: every unit is chosen.
  const [count, setCount] = useState(preset !== undefined && units !== null ? units : 1);
  const partialQty = units !== null && count < units ? count : null;
  const [note, setNote] = useState('');
  const [ownBusy, setOwnBusy] = useState(false);
  const [ownError, setOwnError] = useState<string | null>(null);
  const mode = approverMode(authority.managers);

  // Someone who may void answers the two questions and it is done: the second tap voids.
  const voidOwn = useCallback(
    async (why: string, made: boolean) => {
      setOwnBusy(true);
      setOwnError(null);
      try {
        await onConfirm({
          reasonCode: why,
          note: note.trim() === '' ? null : note.trim(),
          wasPrepared: made,
          ...(partialQty === null ? {} : { qty: partialQty }),
          authorizer: null,
        });
      } catch (error) {
        const refused = error instanceof PosError && error.code === 'approver_not_allowed';
        setOwnError(refused ? S.pos.voidSheet.ownRefused : messageOf(error));
        // Refused by this tablet's own list: a manager's PIN takes over, the answers stay.
        setOwnFailed(refused);
        setOwnBusy(false);
      }
    },
    [onConfirm, note, partialQty],
  );

  const voidQuick = useCallback(
    async (why: string) => {
      setOwnBusy(true);
      setOwnError(null);
      try {
        await onConfirm({
          reasonCode: why,
          note: note.trim() === '' ? null : note.trim(),
          wasPrepared: false,
          ...(partialQty === null ? {} : { qty: partialQty }),
          quick: true,
          authorizer: null,
        });
      } catch (error) {
        // The window closed on the way (or this tablet knows better): today's flow, answers kept.
        setQuickOn(false);
        setOwnError(messageOf(error));
        setOwnBusy(false);
      }
    },
    [onConfirm, note, partialQty],
  );

  const confirm = useCallback(
    async (who: { id: string }, keys: NonNullable<VoidDishInput['authorizer']>['keys']) => {
      if (reason === null || prepared === null) return;
      await onConfirm({
        reasonCode: reason,
        note: note.trim() === '' ? null : note.trim(),
        wasPrepared: prepared,
        ...(partialQty === null ? {} : { qty: partialQty }),
        authorizer: { staffId: who.id, keys },
      });
    },
    [onConfirm, prepared, reason, note, partialQty],
  );
  const pin = useManagerPin(
    authority,
    authority.managers,
    !canVoid && !quickOn && reason !== null && prepared !== null,
    confirm,
    mode === 'pin',
  );
  const { manager, ready, waitMs } = pin;

  const blocker = paid
    ? S.pos.voidSheet.paidFirst
    : !canVoid && !quickOn && authority.managers.length === 0
      ? S.pos.voidSheet.noManagers
      : reasons.length === 0
        ? S.pos.voidSheet.noReasons
        : null;

  const noteGroup = (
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
        disabled={pin.busy || ownBusy}
        onChange={(event) => {
          setNote(event.target.value);
        }}
      />
    </div>
  );

  return (
    <Sheet
      onClose={onClose}
      title={
        asksHowMany
          ? S.pos.voidSheet.titleOf(line.qty, line.name)
          : S.pos.voidSheet.title(line.name)
      }
      subtitle={
        quickOn
          ? S.pos.voidSheet.subtitleQuick
          : canVoid
            ? S.pos.voidSheet.subtitleSelf
            : S.pos.voidSheet.subtitle
      }
    >
      <div className="pos-item-form pos-void">
        {blocker !== null ? (
          <p className="pos-ticket-error" role="alert">
            <span>{blocker}</span>
          </p>
        ) : (
          <>
            {(canVoid || quickOn) && noteGroup}
            {units !== null && (
              <div className="pos-group" role="radiogroup" aria-labelledby="void-howmany">
                <span className="pos-label" id="void-howmany">
                  {S.pos.voidSheet.howMany}
                </span>
                <div className="pos-quick pos-void-howmany">
                  {[...Array.from({ length: Math.min(units - 1, 5) }, (_, i) => i + 1), units].map(
                    (n) => (
                      <button
                        key={n}
                        type="button"
                        role="radio"
                        aria-checked={count === n}
                        className="pos-chip"
                        disabled={ownBusy || pin.busy}
                        onClick={() => {
                          setCount(n);
                        }}
                      >
                        {n === units ? S.pos.voidSheet.allOf(units) : String(n)}
                      </button>
                    ),
                  )}
                </div>
              </div>
            )}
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
                    disabled={ownBusy}
                    onClick={() => {
                      setReason(r.code);
                      if (quickOn) {
                        void voidQuick(r.code);
                        return;
                      }
                      if (canVoid && prepared !== null) void voidOwn(r.code, prepared);
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
            {!quickOn && (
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
                      disabled={ownBusy}
                      onClick={() => {
                        setPrepared(yes);
                        if (canVoid && reason !== null) void voidOwn(reason, yes);
                      }}
                    >
                      {yes ? S.pos.voidSheet.preparedYes : S.pos.voidSheet.preparedNo}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {preset !== undefined &&
              reason !== null &&
              (quickOn || (canVoid && prepared !== null)) && (
                // #1903: the answers came chosen, so a person who may void confirms with one tap;
                // #2049: so does the sender inside the quick void's window (no PIN, not prepared).
                <button
                  type="button"
                  className="btn btn-primary pos-void-confirm"
                  data-testid="void-confirm"
                  disabled={ownBusy}
                  aria-busy={ownBusy}
                  onClick={() => {
                    if (quickOn) void voidQuick(reason);
                    else if (prepared !== null) void voidOwn(reason, prepared);
                  }}
                >
                  {S.pos.voidSheet.confirmOut}
                </button>
              )}
            {!canVoid && !quickOn && noteGroup}
            {!canVoid && !quickOn && mode === 'pick' && (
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
            )}
            {ownError !== null && (
              <p className="pos-ticket-error" role="alert">
                <span>{ownError}</span>
              </p>
            )}
            {!canVoid && !quickOn && (
              <section className="pos-void-pad" aria-label={S.pos.voidSheet.who} data-ready={ready}>
                {units !== null && (
                  <p className="pos-void-count" data-testid="void-count">
                    {S.pos.voidSheet.countOver(count, units)}
                  </p>
                )}
                <PinPad
                  length={pin.padSize}
                  typed={pin.typed}
                  disabled={!ready || pin.busy || waitMs > 0}
                  shake={pin.shake}
                  message={
                    pin.busy
                      ? S.lock.checking
                      : ready
                        ? (pin.message ?? S.pos.voidSheet.typePin(pin.pickedName))
                        : mode === 'pick'
                          ? S.pos.voidSheet.choose
                          : S.pos.voidSheet.chooseNoPick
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
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
