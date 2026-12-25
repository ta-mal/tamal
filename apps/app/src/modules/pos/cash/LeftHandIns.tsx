import { useRef, useState } from 'react';
import type { DeskLeftHandIn } from '../../../local/leftHandIns';
import type { CashApproval as Approval } from '../../../local/shiftStore';
import type { Authority } from '../../../pin/authority';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { messageOf } from '../useOrderActions';
import { CashApproval } from './CashApproval';

const T = S.pos.cash;

/**
 * #1487 (proposed, recommended default "siguiente-turno"): the cash closed cortes left with a
 * waiter, one row per person ("De un corte cerrado: Ana $137.00"). "Recibir" moves all of it into
 * this drawer's count: one tap for a manager at the register; anyone else gets the manager's PIN
 * pad on the spot (`pos.reopen`, checked again by the server).
 */
export function LeftHandIns(props: {
  rows: readonly DeskLeftHandIn[];
  /** The person at the register holds `pos.reopen`: no PIN asked. */
  mayReopen: boolean;
  authority: Authority | null;
  onReceive: (staffId: string, approval?: Approval) => Promise<unknown>;
}) {
  const [asking, setAsking] = useState<DeskLeftHandIn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  if (props.rows.length === 0) return null;
  const receive = (row: DeskLeftHandIn) => {
    setError(null);
    if (!props.mayReopen) {
      setAsking(row);
      return;
    }
    // a ref, not the state: two taps in one frame must receive it once
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    props.onReceive(row.staffId).then(
      () => {
        inFlight.current = false;
        setBusy(false);
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        inFlight.current = false;
        setBusy(false);
      },
    );
  };
  return (
    <div className="cash-handins" data-testid="cash-left-handins">
      <ul>
        {props.rows.map((h) => {
          const name = h.name ?? T.unknownWaiter;
          return (
            <li key={h.staffId} className="cash-row" data-testid="cash-left-handin">
              <span className="cash-what">
                <b>{T.leftOwes(name, formatCentavos(h.pending))}</b>
              </span>
              <button
                type="button"
                className="btn btn-primary btn-pos"
                aria-label={T.leftAria(name)}
                disabled={busy}
                onClick={() => {
                  receive(h);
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
      {asking !== null && (
        <Sheet
          title={T.leftTitle}
          subtitle={T.leftHint(asking.name ?? T.unknownWaiter, formatCentavos(asking.pending))}
          onClose={() => {
            setAsking(null);
          }}
        >
          <div className="cash-form">
            {props.authority === null ? (
              <p className="alert alert-error" role="alert">
                {T.leftNoApprovers}
              </p>
            ) : (
              <CashApproval
                authority={props.authority}
                approvers={props.authority.reopeners}
                typePin={T.leftTypePin}
                noApprovers={T.leftNoApprovers}
                formReady
                onApproved={async (manager, keys) => {
                  await props.onReceive(asking.staffId, { staffId: manager.id, keys });
                  setAsking(null);
                }}
              />
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}
