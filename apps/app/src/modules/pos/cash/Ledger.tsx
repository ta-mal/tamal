import type { CashMovement } from '@tamal/api-client';
import { useRef, useState } from 'react';
import { isSafeDrop } from '../../../local/safeDrop';
import type { CajaStamp } from '../../../local/shiftDay';
import type { CashDesk } from '../../../local/shiftStore';
import { uncountedCorrections } from '../../../local/uncountedCorrections';
import { formatCentavos, S } from '../../../strings';
import { messageOf } from '../useOrderActions';

const T = S.pos.cash;

/** A time on the tablet's own clock and zone; Caja's rows read `stampOf` (#1776). */
export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

const KIND_WORD: Record<CashMovement['kind'], string> = {
  cash_in: T.cashIn,
  cash_out: T.cashOut,
  withdrawal: T.withdrawal,
  correction: T.correction,
  write_off: T.writeOff,
  tip_payout: T.tipPayout,
};

/** "11:21 a. m.", or "sáb 26 dic" above it when the row is not of today (#1776). */
function Stamp({ stamp }: { stamp: CajaStamp | null }) {
  if (stamp === null) return null;
  if (stamp.date === null) return <>{stamp.time}</>;
  return (
    <>
      <span className="cash-date">{stamp.date}</span> {stamp.time}
    </>
  );
}

/** The drawer's cash movements, oldest first, each with its "Corregir" where it has one. */
export function Ledger(props: {
  desk: Pick<CashDesk, 'movements' | 'receivedTwice' | 'refused' | 'staffNames'> &
    Partial<Pick<CashDesk, 'changeFixes'>>;
  labelOf: (code: string) => string;
  onCorrect: (movement: CashMovement) => void;
  /** #1508: "Quitar de este cajón" on a receipt another drawer also took: one tap. */
  onRemoveTwice: (movement: CashMovement) => Promise<unknown>;
  /**
   * #1669 (proposed, "retiro-contado"): the movements whose amount the person may not see
   * (`hiddenDropAmounts`): shown with no amount and no "Corregir", "El monto se ve en el corte".
   */
  hidden?: ReadonlySet<string>;
  /**
   * #1776: Caja's clock (`useCajaStamps`): each row's time on the server's clock, in the
   * location's zone, dated when not today, as the opening line reads. Default: the tablet's.
   */
  stampOf?: (iso: string) => CajaStamp | null;
}) {
  const { movements, receivedTwice, refused, staffNames } = props.desk;
  const changeFixes = props.desk.changeFixes ?? [];
  const stampOf = props.stampOf ?? ((iso: string) => ({ date: null, time: time(iso) }));
  const hidden = props.hidden ?? new Set<string>();
  // #1760: read as the drawer's sum reads them: from the movements the server did not refuse
  const uncounted = uncountedCorrections(movements.filter((m) => !refused.has(m.id)));
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const remove = (movement: CashMovement) => {
    // a ref, not the state: two taps in one frame must correct it once
    if (inFlight.current) return;
    inFlight.current = true;
    setRemoving(movement.id);
    setError(null);
    props.onRemoveTwice(movement).then(
      () => {
        inFlight.current = false;
        setRemoving(null);
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        inFlight.current = false;
        setRemoving(null);
      },
    );
  };
  return (
    <div className="cash-ledger">
      <h3>{T.inDrawer}</h3>
      {movements.length === 0 && changeFixes.length === 0 ? (
        <p className="cash-note">{T.noMovements}</p>
      ) : (
        <ul>
          {/* #1810 (proposed, "corregir-cambio"): the change corrections that count in this
              drawer, one row each, with what they moved (a cashier knows it: she typed it) */}
          {changeFixes.map((f) => (
            <li key={f.eventId} className="cash-row cash-correction" data-testid="cash-fix-row">
              <span className="cash-time">
                <Stamp stamp={stampOf(f.at)} />
              </span>
              <span className="cash-what">
                {S.pos.changeFix.ledger(
                  f.folio,
                  `${f.difference > 0 ? '+' : ''}${formatCentavos(f.difference)}`,
                )}
              </span>
              <span />
              <span />
            </li>
          ))}
          {movements.map((m) => (
            <li key={m.id} className={`cash-row cash-${m.kind}`} data-testid="cash-row">
              <span className="cash-time">
                <Stamp stamp={stampOf(m.created_at)} />
              </span>
              <span className="cash-what">
                {/* #1656: a drop to the safe reads "Retiro a caja fuerte", its word once */}
                {isSafeDrop(m) ? (
                  <b>{props.labelOf(m.reason_code)}</b>
                ) : (
                  <>
                    <b>{KIND_WORD[m.kind]}</b> {props.labelOf(m.reason_code)}
                  </>
                )}
                {m.from_staff_id != null && staffNames.has(m.from_staff_id) && (
                  // #1510: whose cash it was
                  <i> {T.fromWaiter(staffNames.get(m.from_staff_id) ?? '')}</i>
                )}
                {/* #1669: a hidden drop's note could say its amount ("eran 750"): not shown */}
                {m.note != null && !hidden.has(m.id) && <i> {m.note}</i>}
                {hidden.has(m.id) && <i> {T.dropAmountLater}</i>}
                {receivedTwice.has(m.id) && (
                  // #1496: another drawer received the same cash of a closed corte
                  <span className="cash-twice" role="status" data-testid="cash-twice">
                    {T.receivedTwice}
                    <button
                      type="button"
                      className="btn btn-outline cash-fix"
                      disabled={removing !== null}
                      onClick={() => {
                        remove(m);
                      }}
                    >
                      {T.removeFromDrawer}
                    </button>
                    {error !== null && removing === null && (
                      <span className="alert alert-error" role="alert">
                        {error}
                      </span>
                    )}
                  </span>
                )}
                {uncounted.get(m.id) === 'payout' && (
                  // #1758 (proposed, "pago-sin-corregir"): another tablet's correction of a payout
                  <span className="cash-refused" role="status" data-testid="cash-payout-fix">
                    {T.payoutFixIgnored}
                  </span>
                )}
                {uncounted.get(m.id) === 'elsewhere' && (
                  // #1760 (proposed, "corrige-su-cajon"): it corrects no movement of this drawer
                  <span className="cash-refused" role="status" data-testid="cash-fix-elsewhere">
                    {T.fixElsewhere}
                  </span>
                )}
                {refused.has(m.id) && (
                  // #1513: the server stored none of it: in no drawer, settling no hand-in
                  <span className="cash-refused" role="status" data-testid="cash-refused">
                    {T.movementRefused}
                  </span>
                )}
              </span>
              {hidden.has(m.id) ? (
                <span className="cash-amount" data-testid="cash-amount-hidden" aria-hidden="true">
                  —
                </span>
              ) : (
                <span className="cash-amount">
                  {m.kind === 'correction'
                    ? `${m.amount > 0 ? '+' : ''}${formatCentavos(m.amount)}`
                    : formatCentavos(m.amount)}
                </span>
              )}
              {/* #1502: a write-off is in no drawer, so it has no correction; nor has a
                  movement the server refused (#1513), nor (#1576) a payout of card tips, nor
                  (#1669) a drop whose amount is hidden (the correction sheet shows it) */}
              {/* TODO: #2299 offer "Corregir" on a tip payout once ERMO decides (reverses #1758) */}
              {!hidden.has(m.id) &&
              m.kind !== 'correction' &&
              m.kind !== 'write_off' &&
              m.kind !== 'tip_payout' &&
              !refused.has(m.id) ? (
                <button
                  type="button"
                  className="btn btn-outline cash-fix"
                  onClick={() => {
                    props.onCorrect(m);
                  }}
                >
                  {T.correct}
                </button>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
