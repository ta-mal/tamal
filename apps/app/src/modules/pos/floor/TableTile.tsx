import type { Order } from '@tamal/api-client';
import { Fragment, memo, type ReactNode } from 'react';
import type { FloorTable } from '../../../local/index';
import { es, formatCentavos } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { minutesOpen, unsentLines } from '../orders';
import { oldestOf, type TableStage, tableStage, totalOf } from './floor';

/** The pill of each state. The words say the state; the colour only repeats it. */
export const STAGE_PILL: Readonly<Record<TableStage, string>> = {
  free: 'pill',
  open: 'pill pill-accent',
  bill: 'pill pill-pending',
  paying: 'pill pill-ok',
};

/** Text for the eye and, where it is an abbreviation, the whole words for a screen reader. */
export function Said({ seen, spoken }: { seen: string; spoken: string }) {
  return (
    <>
      <span aria-hidden="true">{seen}</span>
      <span className="sr-only">{spoken}</span>
    </>
  );
}

/**
 * Who, how many guests, for how long (when `minutes` is given) and how much is not sent yet:
 * the small line of a table or of a card. Only the facts the order has.
 */
export function OrderFacts({
  order,
  who,
  minutes,
}: {
  order: Order;
  who: string | null;
  minutes?: number;
}) {
  const unsent = unsentLines(order).length;
  const facts: ReactNode[] = [];
  if (who !== null) facts.push(who);
  if (order.guests != null) {
    facts.push(
      <Said seen={es.pos.guests(order.guests)} spoken={es.pos.guestsSpoken(order.guests)} />,
    );
  }
  if (minutes !== undefined) {
    facts.push(<Said seen={es.pos.elapsed(minutes)} spoken={es.pos.elapsedSpoken(minutes)} />);
  }
  if (unsent > 0) facts.push(<b className="pos-unsent">{es.pos.unsent(unsent)}</b>);
  return facts.map((fact, index) => (
    // The facts of one order never change places: the index is their identity. The dot holds
    // on to the fact before it, so a line never starts with one.
    <Fragment key={index}>
      {index > 0 && '\u00A0· '}
      {fact}
    </Fragment>
  ));
}

interface TableTileProps {
  floorTable: FloorTable;
  /** The device's clock: what "25 min" is measured against. */
  now: number;
  who: (staffId: string) => string | null;
  onOpen: (floorTable: FloorTable) => void;
}

/**
 * One table of the floor: a button as big as the tile. Free: dashed, with its seats. Taken:
 * who has it, for how long and how much, and the state in words ("Abierta", "Cuenta pedida").
 */
export const TableTile = memo(function TableTile({ floorTable, now, who, onOpen }: TableTileProps) {
  const { table, orders } = floorTable;
  const stage = tableStage(orders);
  const first = orders[0];
  const oldest = oldestOf(orders);
  const minutes = oldest === undefined ? 0 : minutesOpen(oldest, now);
  return (
    <button
      type="button"
      className={`pos-table is-${stage}`}
      onClick={() => {
        onOpen(floorTable);
      }}
    >
      <span className="pos-table-head">
        <span className="pos-table-label">
          <span className="sr-only">{es.pos.floor.tableWord} </span>
          {table.label}
        </span>
        <span className={STAGE_PILL[stage]}>{es.pos.stage[stage]}</span>
      </span>
      {first === undefined ? (
        <span className="pos-table-who">
          {table.seats != null && es.pos.floor.seats(table.seats)}
        </span>
      ) : (
        <>
          <span className="pos-table-who">
            {orders.length > 1 ? (
              es.pos.floor.orders(orders.length)
            ) : (
              <OrderFacts order={first} who={who(first.assigned_to)} />
            )}
          </span>
          <span className="pos-table-foot">
            <span className="pos-table-time">
              <Icon name="clock" />
              <Said seen={es.pos.elapsed(minutes)} spoken={es.pos.elapsedSpoken(minutes)} />
            </span>
            <span className="pos-table-amount num">{formatCentavos(totalOf(orders))}</span>
          </span>
        </>
      )}
    </button>
  );
});
