import type { DeskTipReversed } from '../../../local/shiftStore';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.cash;

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): each tip a payout paid a waiter
 * whose payment was refunded or reversed since, one row per tip ("Propina pagada y revertida:
 * Ana $36.83 (A-0012)"), and what to do in words. Nothing is owed again and no payout is undone:
 * the manager decides, so this list has no button.
 */
// TODO: #1659 let a manager mark a row settled (recovered or absorbed), so it is not collected twice.
export function TipsReversed(props: { rows: readonly DeskTipReversed[] }) {
  if (props.rows.length === 0) return null;
  return (
    <div className="cash-handins" data-testid="cash-tips-reversed">
      <ul>
        {props.rows.map((r) => (
          <li key={r.paymentId} className="cash-row" data-testid="cash-tip-reversed">
            <span className="cash-what">
              <b>
                {T.reversedTipRow(r.name ?? T.reversedTipNobody, formatCentavos(r.tip), r.folio)}
              </b>
            </span>
          </li>
        ))}
      </ul>
      <p className="cash-note">{T.reversedTipsHint}</p>
    </div>
  );
}
