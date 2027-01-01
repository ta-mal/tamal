import { isApiError, type ClosedShift } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { localDb } from '../../../local/store';
import { readDayRule, type DayRule } from '../../../local/storedLocation';
import { stampOnServer } from '../../../local/shiftDay';
import { useTabletErp } from '../../../shell/tabletErp';
import { formatCentavos, S } from '../../../strings';
import { differenceOf } from './count';
import { PastCorte } from './PastCorte';
import { pastCorteRows, pastCortesStart, type PastCorteRow } from './pastCorteRules';
import { PAST_ES as T } from './pastCortesStrings';
import { useServerNow } from './ShiftHead';

type Shown =
  | { kind: 'loading' }
  | { kind: 'rows'; rows: PastCorteRow[] }
  | { kind: 'failed' }
  | { kind: 'refused' };

/**
 * #2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): the closed shifts
 * of the last 7 days, the latest first; one tap opens a corte to read or reprint (2 taps from
 * Caja). Read from the server through the PIN session (`GET /v1/closed-shifts`), which decides
 * whose: a manager sees every one of the location, a cashier only hers. Read-only: the recount
 * of the last shift stays its own button on Caja, with its rules.
 */
export function PastCortes({ onBack }: { onBack?: () => void }) {
  const erp = useTabletErp();
  const serverNow = useServerNow();
  const [location, setLocation] = useState<DayRule | null | undefined>(undefined);
  const [shown, setShown] = useState<Shown>({ kind: 'loading' });
  const [open, setOpen] = useState<PastCorteRow | null>(null);
  const [asks, setAsks] = useState(0);
  const api = erp?.api ?? null;
  const locationId = erp?.location.id ?? null;
  // the cashier's own list says so; the server already holds only hers
  const every = erp?.permissions.includes('reports.read') === true;

  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readDayRule)
      .then(
        (found) => {
          if (!stopped) setLocation(found);
        },
        () => {
          if (!stopped) setLocation(null);
        },
      );
    return () => {
      stopped = true;
    };
  }, []);

  // asked once per open (and on "Intentar de nuevo")
  const start = location === undefined ? null : pastCortesStart(location, serverNow);
  useEffect(() => {
    if (api === null || locationId === null || start === null) return;
    let stopped = false;
    setShown({ kind: 'loading' });
    api.listAll('listClosedShifts', { query: { location_id: locationId, start, limit: 20 } }).then(
      (found: ClosedShift[]) => {
        if (!stopped) setShown({ kind: 'rows', rows: pastCorteRows(found) });
      },
      (failure: unknown) => {
        if (stopped) return;
        const refused = isApiError(failure) && failure.status === 403;
        setShown({ kind: refused ? 'refused' : 'failed' });
      },
    );
    return () => {
      stopped = true;
    };
    // `start` is a date: the minute's tick leaves it equal, so only a new business day asks again
  }, [api, locationId, start, asks]);

  if (open !== null) {
    return (
      <PastCorte
        shiftId={open.id}
        cashier={open.cashier}
        onBack={() => {
          setOpen(null);
        }}
      />
    );
  }
  const stamp = (iso: string) => stampOnServer(iso, location ?? null, serverNow);
  return (
    <section className="cash cash-past" aria-labelledby="cash-past-title">
      <header className="cash-past-head">
        <h2 id="cash-past-title">{T.title}</h2>
        {onBack !== undefined && (
          <button type="button" className="btn btn-outline btn-pos" onClick={onBack}>
            {T.back}
          </button>
        )}
      </header>
      <p className="cash-sub">{every ? T.sub : T.subOwn}</p>
      {api === null ? (
        <p className="cash-note" role="status">
          {T.noServer}
        </p>
      ) : shown.kind === 'loading' ? (
        <p className="cash-note" role="status">
          {T.loading}
        </p>
      ) : shown.kind === 'refused' ? (
        <p className="alert alert-error" role="alert">
          {T.refused}
        </p>
      ) : shown.kind === 'failed' ? (
        <div className="cash-past-failed">
          <p className="alert alert-error" role="alert">
            {T.failed}
          </p>
          <button
            type="button"
            className="btn btn-outline btn-pos"
            onClick={() => {
              setAsks((n) => n + 1);
            }}
          >
            {T.retry}
          </button>
        </div>
      ) : shown.rows.length === 0 ? (
        <p className="cash-note" role="status" data-testid="cash-past-empty">
          {T.empty}
        </p>
      ) : (
        <ul className="cash-past-list" data-testid="cash-past-list">
          {shown.rows.map((row) => (
            <li key={row.id}>
              <PastRow row={row} stamp={stamp} onOpen={setOpen} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One closed shift: who, when, the corte's figures and its note; the whole row opens it. */
export function PastRow({
  row,
  stamp,
  onOpen,
}: {
  row: PastCorteRow;
  stamp: (iso: string) => ReturnType<typeof stampOnServer>;
  onOpen: (row: PastCorteRow) => void;
}) {
  const from = stamp(row.openedAt);
  const to = stamp(row.closedAt);
  const fromText = from === null ? '' : from.date === to?.date ? from.time : whole(from);
  const span = to === null ? '' : T.span(to.date ?? T.today, fromText, to.time);
  const diff = row.difference === null ? null : differenceOf(row.difference);
  const C = S.pos.cash;
  return (
    <button
      type="button"
      className="cash-past-row"
      data-testid="cash-past-row"
      onClick={() => {
        onOpen(row);
      }}
    >
      <span className="cash-past-who">
        <strong>{row.cashier}</strong>
        <span className="cash-time">{span}</span>
      </span>
      <span className="cash-past-figures">
        {row.counted === null
          ? T.noCount
          : T.figures(formatCentavos(row.expected), formatCentavos(row.counted))}
      </span>
      {diff !== null && (
        <span className={`cash-past-diff cash-past-diff-${diff.kind}`}>
          {diff.kind === 'exact'
            ? C.exact
            : `${diff.kind === 'over' ? C.over : C.short} ${formatCentavos(diff.amount)}`}
        </span>
      )}
      {row.note !== null && <span className="cash-past-note">{row.note}</span>}
    </button>
  );
}

const whole = (stamp: { date: string | null; time: string }) =>
  stamp.date === null ? stamp.time : `${stamp.date} ${stamp.time}`;
