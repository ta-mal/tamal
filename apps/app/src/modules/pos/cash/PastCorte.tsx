import type { ShiftReport } from '@tamal/api-client';
import type { TicketContext } from '@tamal/tickets';
import { useEffect, useState } from 'react';
import { readTicketContext } from '../../../local/queries';
import { shiftReportLines } from '../../../local/shiftReport';
import { localDb } from '../../../local/store';
import { P as PRINT } from '../../../print/printStrings';
import { printQueue } from '../../../print/service';
import { ShiftPrintStatus } from '../../../print/ShiftPrintStatus';
import { printShiftReport } from '../../../print/shiftPrint';
import { useTabletErp } from '../../../shell/tabletErp';
import { formatCentavos, S } from '../../../strings';
import { CorteCases } from './CorteCases';
import { differenceOf } from './count';
import { PAST_ES as T } from './pastCortesStrings';

const C = S.pos.cash;
const PT = PRINT.shiftReport;

/**
 * #2000 (proposed, "cortes-anteriores"): one closed shift's corte, as the server works it out
 * (`GET /v1/closed-shifts/{id}`), with the same figures, cases and ticket as the corte at the
 * close, and **Reimprimir corte** through the same print path. Read-only: nothing here counts
 * the drawer again.
 */
export function PastCorte({
  shiftId,
  cashier,
  onBack,
}: {
  shiftId: string;
  cashier: string;
  onBack: () => void;
}) {
  const erp = useTabletErp();
  const api = erp?.api ?? null;
  const [found, setFound] = useState<
    { report: ShiftReport; context: TicketContext } | 'failed' | null
  >(null);
  const [printed, setPrinted] = useState<'printing' | 'copy' | null>(null);
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    if (api === null) return;
    let stopped = false;
    setFound(null);
    Promise.all([
      api.call('getClosedShift', { path: { id: shiftId } }),
      localDb().then(readTicketContext),
    ]).then(
      ([report, context]) => {
        if (stopped) return;
        setFound(context === null ? 'failed' : { report, context });
      },
      () => {
        if (!stopped) setFound('failed');
      },
    );
    return () => {
      stopped = true;
    };
  }, [api, shiftId, asks]);

  const back = (
    <button type="button" className="btn btn-outline btn-pos" onClick={onBack}>
      {T.backToList}
    </button>
  );
  if (found === null || found === 'failed') {
    return (
      <section className="cash cash-closed" aria-labelledby="cash-past-corte-title">
        <h2 id="cash-past-corte-title">{T.corteTitle(cashier)}</h2>
        {found === null ? (
          <p className="cash-note" role="status">
            {T.loading}
          </p>
        ) : (
          <>
            <p className="alert alert-error" role="alert">
              {T.readFailed}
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
          </>
        )}
        {back}
      </section>
    );
  }
  const { report, context } = found;
  const diff = differenceOf(report.difference ?? 0);
  const note = report.shift.close?.note ?? null;
  return (
    <section className="cash cash-closed" aria-labelledby="cash-past-corte-title">
      <h2 id="cash-past-corte-title">{T.corteTitle(report.cashier_name || cashier)}</h2>
      <dl className="cash-result">
        <div>
          <dt>{C.expected}</dt>
          <dd data-testid="past-expected">{formatCentavos(report.expected_cash)}</dd>
        </div>
        <div>
          <dt>{C.counted}</dt>
          <dd data-testid="past-counted">{formatCentavos(report.counted_cash ?? 0)}</dd>
        </div>
        <div className={`cash-diff-${diff.kind}`}>
          <dt>{C.difference}</dt>
          <dd data-testid="past-difference">
            {diff.kind === 'exact'
              ? C.exact
              : `${diff.kind === 'over' ? C.over : C.short} ${formatCentavos(diff.amount)}`}
          </dd>
        </div>
      </dl>
      {note !== null && (
        <p className="cash-note" data-testid="past-note">
          <strong>{T.noteLabel}:</strong> {note}
        </p>
      )}
      <CorteCases report={report} context={context} />
      <h3>{C.report}</h3>
      <pre className="cash-ticket" data-testid="past-ticket">
        {shiftReportLines(report, context, new Date().toISOString(), false).join('\n')}
      </pre>
      <button
        type="button"
        className="btn btn-primary btn-pos"
        onClick={() => {
          setPrinted(
            printShiftReport(printQueue, {
              shiftId,
              report,
              context,
              nowIso: new Date().toISOString(),
              reprint: true,
            }),
          );
        }}
      >
        {printed === null ? T.reprint : PT.again}
      </button>
      {printed !== null && <ShiftPrintStatus shiftId={shiftId} />}
      {back}
    </section>
  );
}
