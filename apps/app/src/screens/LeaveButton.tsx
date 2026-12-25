import { useRef } from 'react';
import { useLocalFloor } from '../local/store';
import { useMyShift } from '../local/useMyShift';
import { formatCentavos, S } from '../strings';

interface Props {
  staffId: string;
  /** Locks the tablet (the PIN screen). */
  onLock: () => void;
  /** Opens "Mi turno", where each open table can be handed over; null when the person has none. */
  onSeeTables: (() => void) | null;
}

const T = S.pos.mine;

/**
 * "Bloquear" (design 08 section 5.9, #1245): a waiter with open tables who leaves is asked to
 * hand them over first, and one who still holds cash is told to give it to the cashier (#1509).
 * It never traps: "Salir así" locks anyway (the table stays theirs, and the idle lock does not
 * ask at all), and with no open table and no cash it locks at once, in one tap.
 */
export function LeaveButton({ staffId, onLock, onSeeTables }: Props) {
  const { floor } = useLocalFloor();
  const sheet = useRef<HTMLDialogElement>(null);
  const mine = floor === null ? 0 : openOf(floor, staffId);
  // #1509: cash she still has to hand over (the open shift's and a closed corte's)
  const cash = useMyShift(staffId).shift?.toHandIn ?? 0;
  return (
    <>
      <button
        type="button"
        className="btn btn-on-dark"
        onClick={() => {
          if (mine === 0 && cash === 0) onLock();
          else sheet.current?.showModal();
        }}
      >
        {S.home.lock}
      </button>
      <dialog ref={sheet} className="sheet" aria-labelledby="leave-title" data-testid="leave-sheet">
        <h2 id="leave-title" className="sheet-title">
          {T.leaveTitle}
        </h2>
        {mine > 0 && <p>{T.leaveBody(mine)}</p>}
        {cash > 0 && (
          <p data-testid="leave-cash">
            <b>{T.leaveCash(formatCentavos(cash))}</b>
          </p>
        )}
        <div className="leave-actions">
          {onSeeTables !== null && (
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => {
                sheet.current?.close();
                onSeeTables();
              }}
            >
              {mine > 0 ? T.leaveSeeTables : T.leaveSeeShift}
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline btn-block"
            onClick={() => {
              sheet.current?.close();
              onLock();
            }}
          >
            {T.leaveAnyway}
          </button>
          <button
            type="button"
            className="btn btn-outline btn-block"
            onClick={() => {
              sheet.current?.close();
            }}
          >
            {T.leaveCancel}
          </button>
        </div>
      </dialog>
    </>
  );
}

/** How many open orders belong to this person on the floor. */
function openOf(
  floor: NonNullable<ReturnType<typeof useLocalFloor>['floor']>,
  staffId: string,
): number {
  const all = [
    ...floor.areas.flatMap((a) => a.tables.flatMap((t) => t.orders)),
    ...floor.elsewhere,
  ];
  return all.filter((o) => o.assigned_to === staffId).length;
}
