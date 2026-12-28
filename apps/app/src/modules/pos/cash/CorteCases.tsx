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
import type { ReactNode } from 'react';
import { formatCentavos, S } from '../../../strings';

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
export function CorteCases(props: { report: ShiftReport; context: TicketContext }) {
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
  if (
    report.voids_count === 0 &&
    remakesCount === 0 &&
    reversedCount === 0 &&
    offMenu.length === 0
  ) {
    return null;
  }
  return (
    <section className="corte-cases" aria-labelledby="corte-cases-title" data-testid="corte-cases">
      <h3 id="corte-cases-title">{T.casesTitle}</h3>
      <Group
        id="voids"
        label={T.casesVoids}
        count={report.voids_count}
        amount={formatCentavos(report.voids_amount)}
        omitted={report.void_items_omitted ?? 0}
      >
        {voids.map((v) => (
          <Case
            key={v.line_id}
            title={`${formatQty(v.qty)} ${v.name} · ${v.folio}`}
            amount={formatCentavos(v.amount)}
            lines={[
              [
                P.courtesyReason(reasonLabel(context, v.reason_code)),
                oneLine(v.note),
                v.was_prepared ? P.wasPrepared : null,
              ],
              [
                P.voidedBy(who(v.by), time(v.at)),
                v.authorized_by == null ? null : P.authorizedBy(who(v.authorized_by)),
              ],
            ]}
          />
        ))}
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

/** One kind of case: a native disclosure, closed, its summary the count and the sum. */
function Group(props: {
  id: string;
  label: string;
  count: number;
  amount: string;
  omitted: number;
  children: ReactNode;
}) {
  if (props.count === 0) return null;
  return (
    <details className="corte-case-group" data-testid={`corte-cases-${props.id}`}>
      <summary>
        <span className="corte-case-label">{props.label}</span>
        <span className="corte-case-count">{props.count}</span>
        <span className="corte-case-amount">{props.amount}</span>
      </summary>
      <ol>{props.children}</ol>
      {props.omitted > 0 && <p className="corte-case-more">{P.omitted(props.omitted)}</p>}
    </details>
  );
}

/** One case: what and how much, then its facts, a line per group of them. */
function Case(props: { title: string; amount: string; lines: (string | null)[][] }) {
  return (
    <li className="corte-case" data-testid="corte-case">
      <div className="corte-case-what">
        <b>{props.title}</b>
        <span className="corte-case-amount">{props.amount}</span>
      </div>
      {props.lines
        .map((facts) => facts.filter((f): f is string => f !== null && f !== ''))
        .filter((facts) => facts.length > 0)
        .map((facts) => (
          <p key={facts.join('|')}>{facts.join(' · ')}</p>
        ))}
    </li>
  );
}
