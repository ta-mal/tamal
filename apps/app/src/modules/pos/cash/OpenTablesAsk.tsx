import type { Order, Shift } from '@tamal/api-client';
import { openAt } from '../../../local/corteOpenOrders';
import { waitingLines } from '../../../local/lineHold';
import { heldOrders } from '../../../local/shiftStore';
import { localDb } from '../../../local/store';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { platesIn } from '../order/lines';
import { orderTitle, unsentLines } from '../orders';

const T = S.pos.cash;

/**
 * #1822 (proposed, recommended default "mesas-abiertas", waiter loop r50): the tables of the
 * shift's location open now (the corte's rule while the shift is open: `openAt`), by the time
 * they were opened. Read when the cashier taps "Cerrar turno", so the count is never stale.
 */
export interface OpenTables {
  /** "Mesa 5", as Mesas names it, the one open the longest first. */
  tables: string[];
  /** TM-1974: dishes nobody sent (plates, held ones left out as on the tile). */
  unsent: number;
  /** TM-1974: open bills with something paid and something still owed. */
  partial: number;
}

export function openTablesOf(shift: Shift, all: readonly Order[]): OpenTables {
  const open = all
    .filter((o) => o.location_id === shift.location_id && openAt(o, null))
    .sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1));
  const unsent = open.reduce((sum, o) => {
    const held = new Set(waitingLines(o).map((l) => l.id));
    return sum + platesIn(unsentLines(o).filter((l) => !held.has(l.id)));
  }, 0);
  return {
    tables: open.map((o) => orderTitle(o)),
    unsent,
    partial: open.filter((o) => o.totals.paid > 0 && o.totals.due > 0).length,
  };
}

export async function readOpenTables(shift: Shift): Promise<OpenTables> {
  return openTablesOf(shift, await heldOrders(await localDb()));
}

/**
 * Asked once before the count when tables are still open: "Hay 4 mesas abiertas. ¿Cerrar el
 * turno de todos modos?", the tables by name (no amount: the count stays blind), "Volver" or
 * "Cerrar de todos modos" (1 more tap, only when a table is open). Nothing is blocked.
 */
export function OpenTablesAsk(props: {
  tables: readonly string[];
  unsent: number;
  partial: number;
  onGo: () => void;
  onBack: () => void;
}) {
  return (
    <Sheet
      title={T.openTablesAsk(props.tables.length, props.unsent, props.partial)}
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
