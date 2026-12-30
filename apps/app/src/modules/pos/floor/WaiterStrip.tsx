import type { ReactNode } from 'react';
import { S } from '../../../strings';
import { Said } from './TableTile';
import type { WaiterChip } from './waiterWaits';

/**
 * #1813: a manager's strip of waiter chips under "Mis mesas / Todas": who holds how many tables
 * and the longest wait among them. A tap shows only that waiter's tables; a second tap clears.
 * The caller decides who sees it (`pos.void`); with no chips there is nothing to draw.
 */
export function WaiterStrip({
  chips,
  chosen,
  onChoose,
  kitchen,
}: {
  chips: readonly WaiterChip[];
  chosen: string | null;
  onChoose: (staffId: string | null) => void;
  /** #1915: the kitchen's pace chip, first in the row. */
  kitchen?: ReactNode;
}) {
  if (chips.length === 0 && kitchen == null) return null;
  return (
    <div className="pos-floor-waiters" role="group" aria-label={S.pos.floor.byWaiter}>
      {kitchen}
      {chips.map((chip) => (
        <button
          key={chip.staffId}
          type="button"
          className={`pos-chip pos-waiter-chip${chip.slow ? ' is-slow' : ''}${chip.idle ? ' is-idle' : ''}`}
          data-testid="waiter-chip"
          aria-pressed={chosen === chip.staffId}
          onClick={() => {
            onChoose(chosen === chip.staffId ? null : chip.staffId);
          }}
        >
          <Said
            seen={S.pos.floor.waiterChip(chip.name, chip.tables, chip.longest)}
            spoken={S.pos.floor.waiterChipSpoken(chip.name, chip.tables, chip.longest)}
          />
        </button>
      ))}
    </div>
  );
}
