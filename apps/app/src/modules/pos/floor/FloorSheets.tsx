import type { Order, Table } from '@tamal/api-client';
import type { FloorTable } from '../../../local/index';
import { es } from '../../../strings';
import { Button } from '../../../ui/Button';
import { Sheet } from '../../../ui/Sheet';
import { POS_CHOICES } from '../config';
import { OrderCard } from './OrderCard';

interface OpenTableSheetProps {
  /** The free table that was tapped, or null while the sheet is closed. */
  table: Table | null;
  /** True while the order is being saved: a second tap must not open a second order. */
  busy: boolean;
  onOpen: (table: Table, guests: number | null) => void;
  onClose: () => void;
}

/** "How many people?" One tap on a number opens the table; the number can be skipped. */
export function OpenTableSheet({ table, busy, onOpen, onClose }: OpenTableSheetProps) {
  return (
    <Sheet
      open={table !== null}
      onClose={onClose}
      title={table === null ? '' : es.pos.floor.openTable(table.label)}
      subtitle={es.pos.floor.howMany}
      footer={
        <Button
          disabled={busy}
          onClick={() => {
            if (table !== null) onOpen(table, null);
          }}
        >
          {es.pos.floor.openWithoutGuests}
        </Button>
      }
    >
      <div className="pos-keys" role="group" aria-label={es.pos.floor.guestsLabel}>
        {POS_CHOICES.guestChoices.map((guests) => (
          <button
            key={guests}
            type="button"
            className="pos-key num"
            disabled={busy}
            onClick={() => {
              if (table !== null) onOpen(table, guests);
            }}
          >
            {guests}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

interface ChooseOrderSheetProps {
  /** A table with more than one open order, or null while the sheet is closed. */
  floorTable: FloorTable | null;
  now: number;
  who: (staffId: string) => string | null;
  onOpen: (order: Order) => void;
  onClose: () => void;
}

/** A table with several open orders (opened on two devices, or on purpose): which one? */
export function ChooseOrderSheet({ floorTable, now, who, onOpen, onClose }: ChooseOrderSheetProps) {
  return (
    <Sheet
      open={floorTable !== null}
      onClose={onClose}
      title={floorTable === null ? '' : es.pos.floor.chooseOrder(floorTable.table.label)}
      subtitle={es.pos.floor.chooseOrderHint}
    >
      <ul className="pos-card-list">
        {floorTable?.orders.map((order) => (
          <li key={order.id}>
            <OrderCard order={order} now={now} who={who} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
