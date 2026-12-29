import type { VoidsReport } from '@tamal/api-client';
import { useMemo } from 'react';
import { formatCentavos } from '../../../strings';
import '../cash/cash.css';
import { VoidItems } from '../voids/VoidItems';
import { dayVoidRows } from '../voids/voidRows';
import { TODAY_ES as T } from './todayStrings';

/**
 * #1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90): "Cancelaciones
 * N · $X" on "Ventas de hoy", closed, one tap opening each void of the day as the corte lists it
 * (dish and table, "19:02 · Anuló Ana · Autorizó Marisol", why). Every row is the server's
 * (`GET /v1/reports/voids`); the reasons are the location's words. Nothing on a day with none.
 */
export function TodayVoids({
  report,
  reasons,
  timeZone,
}: {
  report: VoidsReport;
  reasons: Readonly<Record<string, string>>;
  timeZone: string;
}) {
  const rows = useMemo(() => dayVoidRows(report, reasons, timeZone), [report, reasons, timeZone]);
  if (report.count === 0) return null;
  return (
    <details className="corte-case-group today-voids" data-testid="today-voids">
      <summary>
        <span className="corte-case-label">{T.voids}</span>
        <span className="corte-case-count">{report.count}</span>
        <span className="corte-case-amount">{formatCentavos(report.amount)}</span>
      </summary>
      {report.items_omitted > 0 && (
        <p className="corte-case-more">{T.voidsMore(report.items_omitted)}</p>
      )}
      <ol>
        <VoidItems rows={rows} />
      </ol>
    </details>
  );
}
