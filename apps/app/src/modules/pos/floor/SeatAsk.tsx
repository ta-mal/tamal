import type { FloorTable } from '../../../local/queries';
import { S } from '../../../strings';
import { Sheet } from './FloorSheet';
import { holdParts, tableMark } from './tableMarkView';

const M = S.pos.floor.tableMark;

/**
 * #1923 (proposed, "apartar-mesa"): a tap on a held or out-of-service free table asks before it
 * opens, and never forbids: "Sentar" seats the guests anyway (a hold is then taken off; an
 * out-of-service mark stays), "Cancelar" leaves the table as it is.
 */
export function SeatAsk({
  floorTable,
  onSeat,
  onClose,
}: {
  floorTable: FloorTable;
  onSeat: () => void;
  onClose: () => void;
}) {
  const { table } = floorTable;
  const { heldFor, name } = holdParts(table);
  const text =
    tableMark(table) === 'out' ? M.askOut(table.label) : M.askHeld(table.label, heldFor, name);
  return (
    <Sheet
      onClose={onClose}
      title={M.title(table.label)}
      footer={
        <>
          <button
            type="button"
            className="btn btn-outline btn-pos btn-block"
            data-testid="seat-cancel"
            onClick={onClose}
          >
            {M.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-pos btn-block"
            data-testid="seat-anyway"
            onClick={onSeat}
          >
            {M.seat}
          </button>
        </>
      }
    >
      <p className="pos-seat-ask" data-testid="seat-ask">
        {text}
      </p>
    </Sheet>
  );
}
