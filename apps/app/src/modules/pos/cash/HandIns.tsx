import { useRef, useState } from 'react';
import type { DeskHandIn } from '../../../local/shiftStore';
import { formatCentavos, S } from '../../../strings';
import { messageOf } from '../useOrderActions';

const T = S.pos.cash;

/**
 * #1449 (proposed, recommended default "entrega-caja"): the cash waiters took at the table that
 * they have not handed over yet. One tap on "Recibir" moves what a waiter holds into the drawer's
 * count (a cash-in that names her). Not a shortage: it was never in the drawer.
 */
export function HandIns(props: {
  handIns: readonly DeskHandIn[];
  onReceive: (staffId: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  if (props.handIns.length === 0) return null;
  const receive = (staffId: string) => {
    // a ref, not the state: two taps in one frame must receive it once
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(staffId);
    setError(null);
    props.onReceive(staffId).then(
      () => {
        inFlight.current = false;
        setBusy(null);
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        inFlight.current = false;
        setBusy(null);
      },
    );
  };
  return (
    <div className="cash-handins" data-testid="cash-handins">
      <h3>{T.handInsTitle}</h3>
      <p className="cash-note">{T.handInsHint}</p>
      <ul>
        {props.handIns.map((h) => {
          const name = h.name ?? T.unknownWaiter;
          return (
            <li key={h.staffId} className="cash-row" data-testid="cash-handin">
              <span className="cash-what">
                <b>{T.handInOwes(name, formatCentavos(h.pending))}</b>
              </span>
              <button
                type="button"
                className="btn btn-primary btn-pos"
                aria-label={T.receiveAria(name)}
                disabled={busy !== null}
                onClick={() => {
                  receive(h.staffId);
                }}
              >
                {T.receive}
              </button>
            </li>
          );
        })}
      </ul>
      {error !== null && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
