import { VoidItems } from '../voids/VoidItems';
import { voidRow, whereOf } from '../voids/voidRows';
import { centavos, type ShiftReport } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import {
  formatClock,
  formatQty,
  oneLine,
  paper,
  reasonLabel,
  reversalReason,
  type TicketContext,
} from '@tamal/tickets';
import { formatCentavos, S } from '../../../strings';
import { CorteDiscounts } from './CorteDiscounts';
import { Case, Group } from './CorteGroup';

const T = S.pos.cash;
const P = paper.shift;
const UNKNOWN = '?';

/**
 * #1686 (proposed, recommended default "corte-con-detalle"): above the corte, the shift's voids,
 * remakes and reversed payments, each a group closed by default with its count and sum, so the
 * corte stays readable on one screen; one tap opens a group to each case: the dish or payment,
 * the amount, the reason, who did it and when, and who allowed it (the PIN holder), in the
 * paper's own words. The rows are the report's (`void_items`, `remake_items`,
 * `reversed_payments`), worked out from the documents on the tablet as on the server. Nothing
 * when the shift had none. Shown with the corte, so to whoever the blind count lets see it.
 */
export function CorteCases(props: {
  report: ShiftReport;
  context: TicketContext;
  /** #1970: each void's bill to its table (order id to "Mesa 2"); a bill not here says its folio. */
  tables?: Readonly<Record<string, string>>;
}) {
  const { report, context } = props;
  const zone = context.location.timezone;
  const who = (id: string | null | undefined) =>
    id == null ? UNKNOWN : (report.staff_names[id] ?? UNKNOWN);
  const time = (iso: string) => formatClock(iso, zone);
  const voids = report.void_items ?? [];
  const remakes = report.remake_items ?? [];
  const reversals = report.reversed_payments ?? [];
  const reversedCount = report.reversed_payments_count ?? 0;
  const remakesCount = report.remakes_count ?? 0;
  // #1930 (proposed, "platillo-libre"): the dishes not on the menu the sales sold
  const offMenu = report.off_menu_items ?? [];
  const offMenuOmitted = report.off_menu_items_omitted ?? 0;
  // TODO: #1691 a fourth group, "Cuentas reabiertas": folio, reason, who and who allowed it
  // #1800: and the discounts and courtesies
  const given = (report.discount_reasons ?? []).length + (report.courtesy_reasons ?? []).length > 0;
  if (
    report.voids_count === 0 &&
    remakesCount === 0 &&
    reversedCount === 0 &&
    offMenu.length === 0 &&
    !given
  ) {
    return null;
  }
  return (
    <section className="corte-cases" aria-labelledby="corte-cases-title" data-testid="corte-cases">
      <h3 id="corte-cases-title">{T.casesTitle}</h3>
      <CorteDiscounts report={report} context={context} />
      <Group
        id="voids"
        label={T.casesVoids}
        count={report.voids_count}
        amount={formatCentavos(report.voids_amount)}
        omitted={report.void_items_omitted ?? 0}
      >
        {/* #1970: in the open order's words, with the table: "Anuló Ana · Autorizó Marisol" */}
        <VoidItems
          rows={voids.map((v) =>
            voidRow(
              {
                key: v.line_id,
                name: v.name,
                qty: v.qty,
                amount: v.amount,
                where: whereOf(props.tables, v.order_id, v.folio),
                by: who(v.by),
                allowed: v.authorized_by == null ? '' : who(v.authorized_by),
                at: v.at,
                reason: reasonLabel(context, v.reason_code),
                prepared: v.was_prepared,
                quick: v.quick === true && v.authorized_by == null,
                note: v.note,
              },
              zone,
            ),
          )}
        />
      </Group>
      <Group
        id="remakes"
        label={T.casesRemakes}
        count={remakesCount}
        amount={T.casesCost(formatCentavos(report.remakes_cost ?? centavos(0)))}
        omitted={report.remake_items_omitted ?? 0}
      >
        {remakes.map((m) => (
          <Case
            key={m.event_id}
            title={`${formatQty(m.qty)} ${m.name} · ${m.folio}`}
            amount={m.waste_cost == null ? P.remakeNoCost : formatCentavos(m.waste_cost)}
            lines={[
              [
                m.reason_code == null
                  ? null
                  : P.courtesyReason(paper.kitchen.remakeReasonOf(m.reason_code)),
                oneLine(m.note) === '' ? null : P.remakeChange(oneLine(m.note)),
              ],
              [
                P.remakeBy(who(m.by), time(m.at)),
                m.authorized_by == null ? null : P.authorizedBy(who(m.authorized_by)),
              ],
            ]}
          />
        ))}
      </Group>
      <Group
        id="reversed"
        label={T.casesReversed}
        count={reversedCount}
        amount={formatCentavos(report.reversed_payments_amount ?? centavos(0))}
        omitted={report.reversed_payments_omitted ?? 0}
      >
        {reversals.map((r) => (
          <Case
            key={r.payment_id}
            title={`${paper.bill.method[r.method]} · ${r.folio}`}
            amount={formatCentavos(r.amount)}
            lines={[
              [
                P.courtesyReason(reversalReason(context, r.reason_code)),
                oneLine(r.note),
                r.tip > 0 ? T.casesTip(formatCentavos(r.tip)) : null,
              ],
              [
                P.reversedBy(who(r.by), time(r.at)),
                r.charged_by === r.by ? null : P.chargedBy(who(r.charged_by)),
                r.authorized_by == null ? P.noManagerPin : P.authorizedBy(who(r.authorized_by)),
              ],
              [r.tip_paid_to == null ? null : P.reversedTipPaid(who(r.tip_paid_to))],
            ]}
          />
        ))}
      </Group>
      <Group
        id="offmenu"
        label={P.offMenu}
        count={offMenu.length + offMenuOmitted}
        amount={formatCentavos(cappedSum(offMenu.map((r) => r.amount)))}
        omitted={offMenuOmitted}
      >
        {offMenu.map((r) => (
          <Case
            key={`${r.name}|${r.price}`}
            title={P.offMenuDish(formatQty(r.qty), r.name)}
            amount={formatCentavos(r.amount)}
            lines={[]}
          />
        ))}
      </Group>
    </section>
  );
}
