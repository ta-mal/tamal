import { S } from '../../../strings';
import '../floorActions.css';

/**
 * #1259: "Mesa 6 tiene 2 cuentas · Unir". The floor tile and the bill show it when a table has
 * more than one open bill and the tablet did not join them by itself (something was sent, paid or
 * discounted, or the other tablet made them). One tap on "Unir".
 */
export function TwoBillsBand({
  label,
  count,
  busy,
  failed,
  onJoin,
}: {
  label: string;
  count: number;
  busy: boolean;
  failed: boolean;
  onJoin: () => void;
}) {
  return (
    <div className="pos-twobills" role="status" data-testid="two-bills">
      <span>{S.pos.floor.twoBills(label, count)}</span>
      <button
        type="button"
        className="btn btn-outline btn-pos"
        data-testid="two-bills-join"
        aria-label={S.pos.floor.joinBillsFor(label)}
        disabled={busy}
        onClick={onJoin}
      >
        {S.pos.floor.joinBills}
      </button>
      {failed && <span role="alert">{S.pos.floor.joinFailed}</span>}
    </div>
  );
}
