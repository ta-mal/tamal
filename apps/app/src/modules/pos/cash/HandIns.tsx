import { useRef, useState } from 'react';
import type { Centavos } from '@tamal/api-client';
import type { OtherHandIn } from '../../../local/crossHandIns';
import type { DeskHandIn } from '../../../local/shiftStore';
import { formatCentavos, S } from '../../../strings';
import { messageOf } from '../useOrderActions';

const T = S.pos.cash;

/** One waiter's row: her cash of this shift and (#1511) what she charged into other open shifts. */
interface Row {
  staffId: string;
  name: string;
  pending: number;
  elsewhere: { cashier: string | null; amount: number }[];
}

function rowsOf(
  own: readonly DeskHandIn[],
  others: readonly OtherHandIn[],
  names: ReadonlyMap<string, string>,
): Row[] {
  const rows = new Map<string, Row>();
  const rowOf = (staffId: string): Row => {
    const found = rows.get(staffId);
    if (found !== undefined) return found;
    const fresh = {
      staffId,
      name: names.get(staffId) ?? T.unknownWaiter,
      pending: 0,
      elsewhere: [],
    };
    rows.set(staffId, fresh);
    return fresh;
  };
  for (const h of own) {
    const row = rowOf(h.staffId);
    row.name = h.name ?? row.name;
    row.pending += h.pending;
  }
  for (const o of others) {
    const row = rowOf(o.hand.staffId);
    row.pending += o.hand.pending;
    row.elsewhere.push({ cashier: names.get(o.openedBy) ?? null, amount: o.hand.pending });
  }
  return [...rows.values()];
}

/**
 * #1449 (proposed, recommended default "entrega-caja"): the cash waiters took at the table that
 * they have not handed over yet. One tap on "Recibir" moves what a waiter holds into the drawer's
 * count (a cash-in that names her). Not a shortage: it was never in the drawer. #1511 (proposed,
 * "cualquier-turno"): with what her tablet charged into another open shift of the location, said
 * on her row; the same tap receives it too.
 */
export function HandIns(props: {
  handIns: readonly DeskHandIn[];
  others?: readonly OtherHandIn[];
  staffNames?: ReadonlyMap<string, string>;
  onReceive: (staffId: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const rows = rowsOf(props.handIns, props.others ?? [], props.staffNames ?? new Map());
  if (rows.length === 0) return null;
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
        {rows.map((h) => (
          <li key={h.staffId} className="cash-row" data-testid="cash-handin">
            <span className="cash-what">
              <b>{T.handInOwes(h.name, formatCentavos(h.pending as Centavos))}</b>
              {h.elsewhere.map((e, i) => (
                <small key={i} className="cash-note" data-testid="cash-handin-elsewhere">
                  {T.handInElsewhere(formatCentavos(e.amount as Centavos), e.cashier)}
                </small>
              ))}
            </span>
            <button
              type="button"
              className="btn btn-primary btn-pos"
              aria-label={T.receiveAria(h.name)}
              disabled={busy !== null}
              onClick={() => {
                receive(h.staffId);
              }}
            >
              {T.receive}
            </button>
          </li>
        ))}
      </ul>
      {error !== null && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
