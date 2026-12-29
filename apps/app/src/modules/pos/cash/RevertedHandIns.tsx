import type { DeskRevertedHandIn } from '../../../local/shiftStore';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.cash;

/**
 * #1824 (proposed, recommended default "revertido-no-se-entrega"): per waiter, the cash this
 * drawer received from her of payments reversed since ("Ana entregó $230.00 de un cobro
 * revertido: devuélvelo o regístralo como ajuste."). The drawer's expected cash already left it
 * out, so the cashier gives it back, or records it with "Entrada de efectivo" if it stays. No
 * button: both are ordinary acts of the drawer.
 */
// TODO: #1832 let a manager mark a row settled (given back or recorded), as for reversed tips.
export function RevertedHandIns(props: { rows: readonly DeskRevertedHandIn[] }) {
  if (props.rows.length === 0) return null;
  return (
    <div className="cash-handins" data-testid="cash-reverted-hand-ins">
      <ul>
        {props.rows.map((r) => (
          <li key={r.staffId} className="cash-row" data-testid="cash-reverted-hand-in">
            <span className="cash-what">
              <b>
                {T.revertedHandInRow(r.name ?? T.revertedHandInNobody, formatCentavos(r.amount))}
              </b>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
