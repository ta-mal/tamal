import type { Order } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';
import { staleBill } from '../orders';
import './staleBill.css';

/**
 * TM-2303 (proposed, recommended default, blind loop r161; design 5.4): the total changed after
 * the bill was shown or printed, so the bill the guest holds is short or long. Says so, with one
 * tap that shows the bill again. Nothing while the bill holds. No PIN: money display only.
 */
export function StaleBill({
  order,
  onReshow,
  disabled,
}: {
  order: Order | null;
  /** Opens the bill again (the same as "Cuenta"); without it the line is not shown. */
  onReshow: (() => void) | undefined;
  disabled: boolean;
}) {
  const stale = order === null || onReshow === undefined ? null : staleBill(order);
  if (stale === null) return null;
  return (
    <div className="pos-stale-bill" data-testid="stale-bill" role="status">
      <p>{S.pos.ticket.billStale(formatCentavos(stale.shown), formatCentavos(stale.now))}</p>
      <button
        type="button"
        className="btn btn-outline btn-pos"
        data-testid="stale-bill-reshow"
        disabled={disabled}
        onClick={onReshow}
      >
        {S.pos.ticket.billReshow}
      </button>
    </div>
  );
}
