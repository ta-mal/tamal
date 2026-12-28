import type { Shift } from '@tamal/api-client';
import { openAt } from '../../../local/corteOpenOrders';
import { heldOrders } from '../../../local/shiftStore';
import { localDb } from '../../../local/store';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { orderTitle } from '../orders';

const T = S.pos.cash;

/**
 * #1822 (proposed, recommended default "mesas-abiertas", waiter loop r50): the tables of the
 * shift's location open now (the corte's rule while the shift is open: `openAt`), by the time
 * they were opened. Read when the cashier taps "Cerrar turno", so the count is never stale.
 */
export async function readOpenTables(shift: Shift): Promise<string[]> {
  const orders = await heldOrders(await localDb());
  return orders
    .filter((o) => o.location_id === shift.location_id && openAt(o, null))
    .sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1))
    .map((o) => orderTitle(o)); // "Mesa 5", as Mesas names it
}

/**
 * Asked once before the count when tables are still open: "Hay 4 mesas abiertas. ¿Cerrar el
 * turno de todos modos?", the tables by name (no amount: the count stays blind), "Volver" or
 * "Cerrar de todos modos" (1 more tap, only when a table is open). Nothing is blocked.
 */
export function OpenTablesAsk(props: {
  tables: readonly string[];
  onGo: () => void;
  onBack: () => void;
}) {
  return (
    <Sheet
      title={T.openTablesAsk(props.tables.length)}
      subtitle={T.openTablesHint}
      onClose={props.onBack}
      footer={
        <>
          <button type="button" className="btn btn-outline btn-pos" onClick={props.onBack}>
            {T.openTablesBack}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-pos pos-submit"
            data-testid="open-tables-go"
            onClick={props.onGo}
          >
            {T.openTablesGo}
          </button>
        </>
      }
    >
      <p className="cash-note" data-testid="open-tables-list">
        {props.tables.join(', ')}
      </p>
    </Sheet>
  );
}
