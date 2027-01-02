import type { VoidsReport } from '@tamal/api-client';
import type { TodayGiven } from '../../../local/todayDiscounts';
import { formatCentavos } from '../../../strings';
import { CorteDiscounts } from '../cash/CorteDiscounts';
import '../cash/cash.css';
import { TodayVoids } from './TodayVoids';
import { TODAY_ES as T } from './todayStrings';

/**
 * TM-2345 (proposed, recommended default; blind loop r176): "Descuentos y cortesías N · $X" under
 * "Cancelaciones" on "Ventas de hoy", closed, one tap opening the corte's own lists
 * (`CorteDiscounts`, already open): who gave it, when, what, why, how much. The figures are the
 * tablet's own bills of the business day in the corte's centavos. Nothing on a day with none.
 */
export function TodayDiscounts({ given }: { given: TodayGiven }) {
  const { report, context } = given;
  const courtesies = (report.courtesy_reasons ?? []).reduce((n, r) => n + r.count, 0);
  const discounts = (report.discount_reasons ?? []).reduce((n, r) => n + r.count, 0);
  const count = discounts + courtesies;
  if (count === 0) return null;
  return (
    <details className="corte-case-group today-voids" data-testid="today-discounts">
      <summary>
        <span className="corte-case-label">{T.given}</span>
        <span className="corte-case-count">{count}</span>
        <span className="corte-case-amount">{formatCentavos(report.discounts)}</span>
      </summary>
      <CorteDiscounts report={report} context={context} open />
    </details>
  );
}

/**
 * The closed lines under the total: "Cancelaciones" and "Descuentos y cortesías". Both answer to
 * the same server reading (`GET /v1/reports/voids`, `reports.read`): a refused one (`voids` null)
 * shows neither, so no role sees the discounts who does not see the cancellations.
 */
export function TodayCases(props: {
  voids: VoidsReport | null;
  given: TodayGiven | null;
  reasons: Readonly<Record<string, string>>;
  timeZone: string;
}) {
  if (props.voids === null) return null;
  return (
    <>
      <TodayVoids report={props.voids} reasons={props.reasons} timeZone={props.timeZone} />
      {props.given !== null && <TodayDiscounts given={props.given} />}
    </>
  );
}
