import type { GivenReport } from '../../../local/todayDiscounts';
import {
  billOf,
  discountValue,
  formatClock,
  formatQty,
  oneLine,
  paper,
  reasonLabel,
  type TicketContext,
} from '@tamal/tickets';
import { formatCentavos, S } from '../../../strings';
import { Case, Group, Reason } from './CorteGroup';

const T = S.pos.cash;
const P = paper.shift;
const UNKNOWN = '?';

/**
 * #1800 (proposed, recommended default "descuentos-en-corte"): the corte's discounts and courtesies
 * as two groups of "Para revisar", closed by default with the count and the total the corte prints
 * ("Descuentos" counts the courtesies too). One tap opens a group to its reasons, each with how many
 * and its subtotal (they add up to the total; the courtesies close the discounts as one line), and
 * under each reason every case: the bill and table, the dish or the whole bill, the value, the
 * amount, who gave it and when, who allowed it (the PIN holder). The rows and the sums are the
 * report's, worked out on the tablet as on the server; shown with the corte, so only to whoever the
 * server lets see it.
 */
export function CorteDiscounts(props: {
  report: GivenReport;
  context: TicketContext;
  /** TM-2345: the groups drawn open (inside "Ventas de hoy"'s closed line); closed in the corte. */
  open?: boolean;
}) {
  const { report, context, open } = props;
  const zone = context.location.timezone;
  const who = (id: string | null | undefined) =>
    id == null ? UNKNOWN : (report.staff_names[id] ?? UNKNOWN);
  const given = (by: string, at: string, allowed: string | null | undefined) => [
    P.givenBy(who(by), formatClock(at, zone)),
    allowed == null ? null : P.authorizedBy(who(allowed)),
  ];
  const discounts = report.discount_items ?? [];
  const courtesies = report.courtesy_items ?? [];
  const discountReasons = report.discount_reasons ?? [];
  const courtesyReasons = report.courtesy_reasons ?? [];
  const comped = courtesyReasons.reduce((n, r) => n + r.count, 0);
  const discounted = discountReasons.reduce((n, r) => n + r.count, 0);
  return (
    <>
      <Group
        id="discounts"
        open={open}
        label={T.casesDiscounts}
        count={discounted === 0 ? 0 : discounted + comped}
        amount={formatCentavos(report.discounts)}
        omitted={report.discount_items_omitted ?? 0}
      >
        {discountReasons.map((r) => [
          <Reason
            key={`r-${r.reason_code}`}
            label={reasonLabel(context, r.reason_code)}
            count={r.count}
            amount={formatCentavos(r.amount)}
          />,
          ...discounts
            .filter((d) => d.reason_code === r.reason_code)
            .map((d) => (
              <Case
                key={`${d.order_id}-${d.line_id ?? ''}`}
                title={`${billOf(d)} · ${d.name == null ? P.discountWhole : oneLine(d.name)}`}
                amount={formatCentavos(d.amount)}
                lines={[[discountValue(d), oneLine(d.note)], given(d.by, d.at, d.authorized_by)]}
              />
            )),
        ])}
        {comped > 0 && (
          <Reason
            label={T.casesCourtesiesApart}
            count={comped}
            amount={formatCentavos(report.courtesies)}
          />
        )}
      </Group>
      <Group
        id="courtesies"
        open={open}
        label={T.casesCourtesies}
        count={comped}
        amount={formatCentavos(report.courtesies)}
        omitted={report.courtesy_items_omitted ?? 0}
      >
        {courtesyReasons.map((r) => [
          <Reason
            key={`r-${r.reason_code}`}
            label={reasonLabel(context, r.reason_code)}
            count={r.count}
            amount={formatCentavos(r.amount)}
          />,
          ...courtesies
            .filter((c) => c.reason_code === r.reason_code)
            .map((c) => (
              // TODO: #1785 say "1 de 2" when a courtesy freed only some of the line's units
              <Case
                key={c.line_id}
                title={`${formatQty(c.qty)} ${c.name} · ${billOf(c)}`}
                amount={formatCentavos(c.amount)}
                lines={[[oneLine(c.note)], given(c.by, c.at, c.authorized_by)]}
              />
            )),
        ])}
      </Group>
    </>
  );
}
