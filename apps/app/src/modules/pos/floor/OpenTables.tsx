import type { FloorTable } from '../../../local/queries';
import { S } from '../../../strings';
import { minutesOpen } from '../orders';
import { oldestOf, tableAmountText } from './floor';
import { Said } from './TableTile';
import '../floorOpen.css';

/**
 * TM-1890 ("Abiertas"): every open table as one row, the one open the longest first. A row says
 * the table, who has it, how long it has been open and what it comes to, and one tap on it opens
 * the table as a tile does. `tables` arrives sorted (`openTablesOldestFirst`).
 */
export function OpenTables({
  tables,
  now,
  who,
  onOpen,
}: {
  tables: readonly FloorTable[];
  now: number;
  who: (staffId: string) => string | null;
  onOpen: (table: FloorTable) => void;
}) {
  if (tables.length === 0) return <p className="pos-detail-empty">{S.pos.floor.openEmpty}</p>;
  return (
    <ul className="pos-open-list" aria-label={S.pos.floor.openList}>
      {tables.map((each) => {
        const oldest = oldestOf(each.orders);
        const minutes = oldest === undefined ? 0 : minutesOpen(oldest, now);
        const waiter = oldest === undefined ? null : who(oldest.assigned_to);
        return (
          <li key={each.table.id}>
            <button
              type="button"
              className="pos-open-row"
              onClick={() => {
                onOpen(each);
              }}
            >
              <b className="pos-open-table">
                {S.pos.floor.tableWord} {each.table.label}
              </b>
              <span className="pos-open-waiter">{waiter ?? '?'}</span>
              <span className="pos-open-time">
                <Said seen={S.pos.elapsed(minutes)} spoken={S.pos.elapsedSpoken(minutes)} />
              </span>
              <span className="pos-open-amount">{tableAmountText(each.orders)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
