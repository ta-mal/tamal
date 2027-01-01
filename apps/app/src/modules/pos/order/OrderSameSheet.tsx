import { useState } from 'react';
import type { Floor } from '../../../local/queries';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { messageOf } from '../useOrderActions';

const T = S.pos.same;

/**
 * TM-1844 "Pedir lo mismo": "¿En qué mesa?". One tap on a free table (or "Sin mesa", a takeout)
 * copies the old bill there; the caller opens the new unsent order. A table with an order
 * already is not offered: the copy would land in a bill someone is serving.
 */
export function OrderSameSheet({
  floor,
  onPick,
  onClose,
}: {
  floor: Floor;
  /**
   * Copies the bill to this table (null: no table). Resolves null when saved (the sheet closes),
   * or the words saying why nothing was copied (the sheet stays and shows them); rejects on a
   * failure.
   */
  onPick: (tableId: string | null) => Promise<string | null>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const areas = floor.areas
    .map((area) => ({
      name: area.area.name,
      free: area.tables.filter((t) => t.orders.length === 0),
    }))
    .filter((area) => area.free.length > 0);
  const pick = (tableId: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    onPick(tableId).then(
      (stay) => {
        if (stay === null) {
          onClose();
          return;
        }
        setError(stay);
        setBusy(false);
      },
      (failure: unknown) => {
        setError(messageOf(failure));
        setBusy(false);
      },
    );
  };
  return (
    <Sheet onClose={onClose} title={T.title} subtitle={T.subtitle}>
      <div className="pos-item-form pos-transfer" data-testid="same-sheet">
        {areas.length === 0 && <p className="pos-field-hint">{T.noFreeTables}</p>}
        {areas.map((area) => (
          <div className="pos-group" role="group" aria-label={area.name} key={area.name}>
            <span className="pos-label">{area.name}</span>
            <div className="pos-quick">
              {area.free.map(({ table }) => (
                <button
                  key={table.id}
                  type="button"
                  className="pos-chip"
                  data-table-id={table.id}
                  disabled={busy}
                  onClick={() => {
                    pick(table.id);
                  }}
                >
                  {table.label}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className="pos-quick">
          <button
            type="button"
            className="pos-chip"
            data-testid="same-no-table"
            disabled={busy}
            onClick={() => {
              pick(null);
            }}
          >
            {T.noTable}
          </button>
        </div>
        {error !== null && (
          <p className="pos-ticket-error" role="alert">
            <span>{error}</span>
          </p>
        )}
      </div>
    </Sheet>
  );
}
