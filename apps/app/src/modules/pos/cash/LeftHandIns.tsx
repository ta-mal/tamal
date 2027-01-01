import { useRef, useState } from 'react';
import { WRITE_OFF_REASONS, type WriteOffReason } from '@tamal/tickets';
import type { DeskLeftHandIn } from '../../../local/leftHandIns';
import type { CashApproval as Approval } from '../../../local/shiftStore';
import type { Authority } from '../../../pin/authority';
import { formatCentavos, S } from '../../../strings';
import { cashierHandIn } from '../../../stringsDollars';
import { Sheet } from '../floor/FloorSheet';
import { messageOf } from '../useOrderActions';
import { CashApproval } from './CashApproval';

const T = S.pos.cash;

/** What a sheet is open for: "Recibir" with a manager's PIN, or "Dar por perdido". */
type Asking = { row: DeskLeftHandIn; what: 'receive' } | { row: DeskLeftHandIn; what: 'writeOff' };

/**
 * #1487 (proposed, recommended default "siguiente-turno"): the cash closed cortes left with a
 * waiter, one row per person ("De un corte cerrado: Ana $137.00"). "Recibir" moves all of it into
 * this drawer's count: one tap for a manager at the register; anyone else gets the manager's PIN
 * pad on the spot (`pos.reopen`, checked again by the server).
 *
 * #1502 (proposed, "dar-por-perdido"): "Dar por perdido" writes off what nobody will hand over:
 * one tap opens the reasons, a tap on a reason saves it for a manager at the register; anyone else
 * then gets the manager's PIN pad. It enters no drawer.
 */
export function LeftHandIns(props: {
  rows: readonly DeskLeftHandIn[];
  /** The person at the register holds `pos.reopen`: no PIN asked. */
  mayReopen: boolean;
  authority: Authority | null;
  onReceive: (staffId: string, approval?: Approval) => Promise<unknown>;
  onWriteOff: (staffId: string, reason: WriteOffReason, approval?: Approval) => Promise<unknown>;
}) {
  const [asking, setAsking] = useState<Asking | null>(null);
  const [reason, setReason] = useState<WriteOffReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  if (props.rows.length === 0) return null;

  const close = () => {
    setAsking(null);
    setReason(null);
  };
  // a ref, not the state: two taps in one frame must save it once
  const once = (work: () => Promise<unknown>, done?: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    work().then(
      () => {
        inFlight.current = false;
        setBusy(false);
        done?.();
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        inFlight.current = false;
        setBusy(false);
      },
    );
  };
  const receive = (row: DeskLeftHandIn) => {
    setError(null);
    if (!props.mayReopen) {
      setAsking({ row, what: 'receive' });
      return;
    }
    once(() => props.onReceive(row.staffId));
  };
  const pickReason = (row: DeskLeftHandIn, picked: WriteOffReason) => {
    setReason(picked);
    // a manager at the register: the reason is the last tap
    if (props.mayReopen) once(() => props.onWriteOff(row.staffId, picked), close);
  };

  const sheet = (open: Asking) => {
    const name = open.row.name ?? T.unknownWaiter;
    const amount = formatCentavos(open.row.pending);
    const pad = (ready: boolean, approve: (approval: Approval) => Promise<unknown>) =>
      props.authority === null ? (
        <p className="alert alert-error" role="alert">
          {open.what === 'receive' ? T.leftNoApprovers : T.writeOffNoApprovers}
        </p>
      ) : (
        <CashApproval
          authority={props.authority}
          approvers={props.authority.reopeners}
          typePin={open.what === 'receive' ? T.leftTypePin : T.writeOffTypePin}
          noApprovers={open.what === 'receive' ? T.leftNoApprovers : T.writeOffNoApprovers}
          formReady={ready}
          onApproved={async (manager, keys) => {
            await approve({ staffId: manager.id, keys });
            close();
          }}
        />
      );
    if (open.what === 'receive') {
      return (
        <Sheet
          title={T.leftTitle}
          subtitle={T.leftHint(name, cashierHandIn(open.row.pending, open.row.usd))}
          onClose={close}
        >
          <div className="cash-form">
            {pad(true, (approval) => props.onReceive(open.row.staffId, approval))}
          </div>
        </Sheet>
      );
    }
    return (
      <Sheet title={T.writeOffTitle} subtitle={T.writeOffHint(name, amount)} onClose={close}>
        <div className="cash-form" data-testid="cash-write-off">
          <div className="pos-quick" role="radiogroup" aria-label={T.reason}>
            {WRITE_OFF_REASONS.map((code) => (
              <button
                key={code}
                type="button"
                role="radio"
                aria-checked={reason === code}
                className="pos-chip"
                disabled={busy}
                onClick={() => {
                  pickReason(open.row, code);
                }}
              >
                {T.writeOffReason[code]}
              </button>
            ))}
          </div>
          {!props.mayReopen &&
            reason !== null &&
            pad(true, (approval) => props.onWriteOff(open.row.staffId, reason, approval))}
          {error !== null && (
            <p className="alert alert-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </Sheet>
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
                {/* TM-2105: with dollars, what changes hands */}
                <b>{T.leftOwes(name, cashierHandIn(h.pending, h.usd))}</b>
              </span>
              <button
                type="button"
                className="btn btn-outline btn-pos"
                aria-label={T.writeOffAria(name)}
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setReason(null);
                  setAsking({ row: h, what: 'writeOff' });
                }}
              >
                {T.writeOffAction}
              </button>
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
      {error !== null && asking === null && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
      {asking !== null && sheet(asking)}
    </div>
  );
}
