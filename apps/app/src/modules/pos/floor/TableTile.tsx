import type { Order, Station } from '@tamal/api-client';
import { Fragment, memo, type ReactNode } from 'react';
import { openedAfterJoin } from '../../../local/joinedTables';
import { waitingLines } from '../../../local/lineHold';
import type { FloorTable } from '../../../local/queries';
import { soldOutSentDishes } from '../../../local/soldOutSent';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import type { KitchenStaff } from '../order/allergy';
import { platesIn } from '../order/lines';
import { minutesOpen, unsentLines } from '../orders';
import {
  oldestOf,
  type TableStage,
  tableAmountText,
  tableBillChanged,
  tableKitchenLive,
  tableStage,
} from './floor';
import { type HeldAge, type HeldSend } from './heldAge';
import { HeldFact, heldOnTile, SendHeldChip } from './HeldChip';
import { type KitchenWait, kitchenWaitOf } from './kitchenWait';
import { type ReadyAge, readyAgeOf } from './readyAge';
import { Said } from './Said';
import { initialsOf } from './tableActions';
import { holdParts, tableMark } from './tableMarkView';
import { ReceivedTileLine } from '../ReceivedNotice';
import { TileNote } from './TileNote';
import { useLongPress } from './useLongPress';
import { unsentWaitOf } from './waiterWaits';
import '../floor.css';
import '../floorTiles.css';
import '../floorMarks.css';

/** The pill of each state. The words say the state; the colour only repeats it. */
export const STAGE_PILL: Readonly<Record<TableStage, string>> = {
  free: 'pos-pill',
  open: 'pos-pill is-open',
  bill: 'pos-pill is-bill',
  paying: 'pos-pill is-paying',
  qr: 'pos-pill is-qr',
  qrCapturing: 'pos-pill is-qr',
  settled: 'pos-pill is-settled',
};

/**
 * Who, how many guests, for how long (when `minutes` is given) and how much is not sent yet:
 * the small line of a table or of a card. Only the facts the order has.
 */
export function OrderFacts({
  order,
  who,
  minutes,
  waiting,
  pickup,
  heldAge,
}: {
  order: Order;
  /** TM-2169: how long the held dishes have waited; left out: just "N en espera". */
  heldAge?: HeldAge | null | undefined;
  who: string | null;
  /** #1649: "13:40" when the guest comes for a take-out for later: shown as "Recoge 13:40". */
  pickup?: string | null | undefined;
  minutes?: number;
  /** #1600: the food's wait (whole minutes): shown as "En cocina N min" in place of the time open. */
  waiting?: { minutes: number; slow: boolean };
}) {
  // #1714: dishes held on purpose ("2 en espera", calm) read apart from forgotten ones (red).
  // #1726: counted in plates (3 × Taco is 3), like the Enviar button and "listos".
  const heldLines = waitingLines(order);
  const held = platesIn(heldLines);
  const heldIds = new Set(heldLines.map((l) => l.id));
  const unsent = platesIn(unsentLines(order).filter((l) => !heldIds.has(l.id)));
  const facts: ReactNode[] = [];
  // #1693: a bar tab moved to a table keeps its name ("Don Memo" on Mesa 5).
  const name = order.table_id != null ? (order.name?.trim() ?? '') : '';
  if (name !== '') facts.push(name);
  if (who !== null) facts.push(who);
  if (order.guests != null) {
    facts.push(
      <Said seen={S.pos.guests(order.guests)} spoken={S.pos.guestsSpoken(order.guests)} />,
    );
  }
  if (pickup != null && pickup !== '') {
    facts.push(<b className="pos-pickup">{S.pos.kitchen.pickup(pickup)}</b>);
  }
  if (waiting !== undefined) {
    facts.push(
      <span
        className={`pos-table-time${waiting.slow ? ' is-slow' : ''}`}
        data-testid="card-kitchen-wait"
      >
        <Icon name="clock" />
        <Said
          seen={S.pos.kitchen.waiting(waiting.minutes)}
          spoken={S.pos.kitchen.waitingSpoken(waiting.minutes)}
        />
      </span>,
    );
  } else if (minutes !== undefined) {
    facts.push(<Said seen={S.pos.openFor(minutes)} spoken={S.pos.openForSpoken(minutes)} />);
  }
  if (unsent > 0) facts.push(<b className="pos-unsent">{S.pos.unsent(unsent)}</b>);
  if (held > 0) facts.push(<HeldFact held={held} age={heldAge} />);
  return facts.map((fact, index) => (
    // The facts of one order never change places: the index is their identity. The dot holds
    // on to the fact before it, so a line never starts with one.
    <Fragment key={index}>
      {index > 0 && ' · '}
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
  /** #1242: the table's actions, from its "⋯" or a long press; left out: none (a free table). */
  onActions?: ((floorTable: FloorTable) => void) | undefined;
  /** #1242: another waiter's table in "Mis mesas": dimmed, with the initials of who has it. */
  dimmedFor?: string | null | undefined;
  /** #1242: "Cambiar de mesa" is picking: a free table lifts, a taken one does nothing. */
  pick?: 'target' | 'blocked' | null | undefined;
  /** #1543: the location's stations; only kitchen ones hold the tile's "En cocina". */
  stations?: readonly Station[] | undefined;
  /** #1573: who holds `pos.kitchen`: a "Listo" counts on the tile as it does on Cocina. */
  kitchen?: KitchenStaff | undefined;
  /** #1543: lines this tablet marked served and has not saved yet ("Deshacer" window). */
  held?: ReadonlySet<string> | undefined;
  /** #1543: a tap on "Lista para servir" marks those dishes served; left out: a plain chip. */
  onServed?: ((floorTable: FloorTable) => void) | undefined;
  /** TM-2169: "Mandar N en espera" sends the held dishes (the targets it was offered). */
  onSendHeld?: ((floorTable: FloorTable, targets: HeldSend[]) => void) | undefined;
  /**
   * #1903: the dishes agotado on this tablet's menu now; left out: no sold-out mark. TM-2169: a
   * held dish of one never goes with "Mandar N en espera" (#1623).
   */
  soldOut?: ReadonlySet<string> | undefined;
}

/**
 * One table of the floor: a button as big as the tile. Free: dashed, with its seats. Taken:
 * who has it, for how long and how much, and the state in words ("Abierta", "Cuenta pedida").
 * A taken table also has its "⋯" and answers to a long press with its actions (#1242).
 */
export const TableTile = memo(function TableTile({
  floorTable,
  now,
  who,
  onOpen,
  onActions,
  dimmedFor,
  pick,
  stations,
  kitchen,
  held,
  onServed,
  onSendHeld,
  soldOut,
}: TableTileProps) {
  const { table, orders } = floorTable;
  // #1903: the sent dishes that ran out before the kitchen finished them, by name.
  const outDishes = soldOut === undefined ? [] : soldOutSentDishes(orders, soldOut, kitchen);
  // TM-1830: a table another table's bill took in is occupied, in the style of an open one.
  const joined = floorTable.joinedInto !== undefined && orders.length === 0;
  const stage = joined ? 'open' : tableStage(orders, now);
  const first = orders[0];
  const oldest = oldestOf(orders);
  const minutes = oldest === undefined ? 0 : minutesOpen(oldest, now);
  // Once the bill is asked for or paid the food is out: the clock is the time open again.
  // TM-2303: a bill asked and then changed has dishes after it: the kitchen's side still counts.
  const live = joined || tableKitchenLive(orders, now);
  const wait = live ? kitchenWaitOf(orders, now, { stations, served: held, kitchen }) : null;
  const unsent = live && wait === null ? unsentWaitOf(orders, now) : null;
  // TM-2309: from its first minute a ready table says how long it has waited, amber from 10.
  const age =
    wait?.state === 'ready' ? readyAgeOf(orders, now, { stations, served: held, kitchen }) : null;
  const readyAge = age !== null && age.minutes >= 1 ? age : null;
  // #1923: a free table has its "⋯" too (hold it, take it out of service) when the floor offers it.
  const withActions = onActions !== undefined;
  const mark = first === undefined && !joined ? tableMark(table) : null;
  // The chip is its own button beside the tile's (a button holds no button): one tap serves.
  const serve = wait?.state === 'ready' && onServed !== undefined && pick == null;
  // TM-2169: the held dishes' age (one bill on the tile) and the chip that sends them.
  const heldNow = heldOnTile(orders, now, { stations, kitchen, served: held }, soldOut, {
    open: live,
    sendable: onSendHeld !== undefined && pick == null,
  });
  const press = useLongPress(() => {
    if (withActions) onActions(floorTable);
  });
  const classes = [
    'pos-table',
    `is-${stage}`,
    mark === 'held' ? 'is-held' : '',
    mark === 'out' ? 'is-out' : '',
    joined ? 'is-joined' : '',
    dimmedFor != null ? 'is-dimmed' : '',
    pick === 'target' ? 'is-pick' : '',
    pick === 'blocked' ? 'is-blocked' : '',
  ]
    .filter((each) => each !== '')
    .join(' ');
  return (
    <div
      className={`pos-table-wrap${withActions ? ' has-more' : ''}${heldNow.plates > 0 ? ' has-held-chip' : ''}`}
    >
      <button
        type="button"
        className={classes}
        data-table-id={table.id}
        aria-disabled={pick === 'blocked' ? true : undefined}
        {...(withActions ? press.props : {})}
        onClick={() => {
          if (pick === 'blocked') return;
          press.guard(() => {
            onOpen(floorTable);
          });
        }}
      >
        <TileBody
          floorTable={floorTable}
          stage={stage}
          minutes={minutes}
          wait={wait}
          readyAge={readyAge}
          unsent={unsent}
          heldAge={heldNow.age}
          serve={serve}
          who={who}
          dimmedFor={dimmedFor}
          pick={pick}
          outDishes={outDishes}
          billChanged={!joined && tableBillChanged(orders, now)}
        />
      </button>
      {serve && (
        <button
          type="button"
          className="pos-table-serve"
          data-testid="tile-kitchen-ready"
          aria-label={
            readyAge === null
              ? S.pos.kitchen.serveSpoken(table.label)
              : S.pos.kitchen.serveAgedSpoken(table.label, readyAge.minutes, readyAge.late)
          }
          onClick={() => {
            onServed(floorTable);
          }}
        >
          <span className={readyPillClass(readyAge)}>
            <Icon name="check" />
            <ReadyWords age={readyAge} />
          </span>
        </button>
      )}
      {heldNow.plates > 0 && (
        <SendHeldChip
          plates={heldNow.plates}
          tableLabel={table.label}
          onSend={() => onSendHeld?.(floorTable, heldNow.targets)}
        />
      )}
      {withActions && (
        <button
          type="button"
          className="pos-table-more"
          data-testid="table-more"
          aria-label={S.pos.floor.moreFor(table.label)}
          onClick={() => {
            onActions(floorTable);
          }}
        >
          <Icon name="more" />
        </button>
      )}
    </div>
  );
});

/**
 * TM-2309 (proposed): a table ready for a minute or more says "Lista hace N min" in place of
 * "Lista para servir" (its button still says who to serve, and amber from 10 minutes); in the
 * first minute the words stay, so the chip keeps the width it always had.
 */
function readyPillClass(age: ReadyAge | null): string {
  return `pos-pill is-ready${age?.late === true ? ' is-late' : ''}`;
}

function ReadyWords({ age }: { age: ReadyAge | null }) {
  if (age === null) return <>{S.pos.kitchen.ready}</>;
  return (
    <Said
      seen={S.pos.kitchen.readyAge(age.minutes)}
      spoken={S.pos.kitchen.readyAgeSpoken(age.minutes, age.late)}
    />
  );
}

function TileBody({
  floorTable,
  stage,
  minutes,
  wait,
  readyAge,
  unsent,
  heldAge,
  serve,
  who,
  dimmedFor,
  pick,
  outDishes,
  billChanged,
}: {
  floorTable: FloorTable;
  /** TM-2309: how long the ready dishes have waited (from one minute), or null. */
  readyAge: ReadyAge | null;
  /** TM-2303: "Cuenta pedida" whose bill no longer holds. */
  billChanged: boolean;
  /** #1903: the sent dishes that ran out before the kitchen finished them (none: empty). */
  outDishes: readonly string[];
  stage: TableStage;
  minutes: number;
  /** TM-2169: how long the held dishes have waited, or null. */
  heldAge: HeldAge | null;
  /** #1813: how long the oldest dish nobody sent has waited, or null. */
  unsent: { minutes: number; slow: boolean } | null;
  /** #1541: the food's wait, or null (then the clock is the time open). */
  wait: KitchenWait | null;
  /** #1543: the chip is the button beside the tile; here it only keeps its place. */
  serve: boolean;
  who: (staffId: string) => string | null;
  dimmedFor: string | null | undefined;
  pick: 'target' | 'blocked' | null | undefined;
}) {
  const { table, orders, joinedInto, holds } = floorTable;
  const first = orders[0];
  const joined = joinedInto !== undefined && first === undefined;
  // #1923: a joined table shows what TM-1830 says, never a hold of its own
  const mark = first === undefined && !joined ? tableMark(table) : null;
  const held = holdParts(table);
  // "21:00 · García", or nothing when the hold has neither (the pill already says "Apartada")
  const heldText = S.pos.floor.tableMark.heldLine(held.heldFor, held.name);
  return (
    <>
      <span className="pos-table-head">
        <span className="pos-table-title">
          <span className="pos-table-label">
            <span className="pos-sr">{S.pos.floor.tableWord} </span>
            {table.label}
          </span>
          {holds !== undefined && (
            <span className="pos-table-also" data-testid="tile-holds">
              {S.pos.floor.alsoHolds(holds.map((each) => each.label))}
            </span>
          )}
        </span>
        {mark === 'out' ? (
          <span className="pos-pill is-service">{S.pos.floor.tableMark.pillOut}</span>
        ) : mark === 'held' ? (
          <span className="pos-pill is-held">{S.pos.floor.tableMark.pillHeld}</span>
        ) : (
          !joined && (
            <span className={STAGE_PILL[stage]}>
              {S.pos.stage[stage]}
              {/* TM-2303: the bill the guest holds is out of date. */}
              {billChanged && (
                <span data-testid="tile-bill-changed"> · {S.pos.stage.billChanged}</span>
              )}
            </span>
          )
        )}
      </span>
      {first === undefined ? (
        <span className="pos-table-who" data-testid={joined ? 'tile-joined' : undefined}>
          {joined
            ? S.pos.floor.unitedTo(joinedInto.table.label)
            : mark === 'held' && heldText !== ''
              ? heldText
              : table.seats != null && S.pos.floor.seats(table.seats)}
        </span>
      ) : (
        <>
          <span className="pos-table-who">
            {orders.length > 1 ? (
              S.pos.floor.accounts(orders.length)
            ) : (
              <OrderFacts order={first} who={who(first.assigned_to)} heldAge={heldAge} />
            )}
          </span>
          <TileNote orders={orders} />
          <ReceivedTileLine orders={orders} />
          {joinedInto !== undefined && orders.some((o) => openedAfterJoin(o, joinedInto.since)) && (
            <b className="pos-unsent" data-testid="tile-joined-review">
              {S.pos.floor.joinedReview(joinedInto.table.label)}
            </b>
          )}
          <span className={`pos-table-foot${unsent !== null ? ' has-unsent' : ''}`}>
            {wait?.state === 'ready' && serve ? (
              <span className={`${readyPillClass(readyAge)} is-placeholder`} aria-hidden="true">
                <Icon name="check" />
                {readyAge === null ? S.pos.kitchen.ready : S.pos.kitchen.readyAge(readyAge.minutes)}
              </span>
            ) : wait?.state === 'ready' ? (
              <span className={readyPillClass(readyAge)} data-testid="tile-kitchen-ready">
                <ReadyWords age={readyAge} />
              </span>
            ) : wait?.state === 'waiting' && wait.done !== undefined ? (
              // #1712: some dishes done, not all: "2 de 3 listos" in the ready pill's style.
              <span className="pos-pill is-ready" data-testid="tile-kitchen-partial">
                <Said
                  seen={S.pos.kitchen.partial(wait.done.ready, wait.done.total)}
                  spoken={S.pos.kitchen.partialSpoken(wait.done.ready, wait.done.total)}
                />
              </span>
            ) : wait?.state === 'waiting' ? (
              <span
                className={`pos-table-time${wait.slow ? ' is-slow' : ''}`}
                data-testid="tile-kitchen-wait"
              >
                <Icon name="clock" />
                <Said
                  seen={S.pos.kitchen.waiting(wait.minutes)}
                  spoken={S.pos.kitchen.waitingSpoken(wait.minutes)}
                />
              </span>
            ) : unsent !== null ? null : (
              <span className="pos-table-time">
                <Icon name="clock" />
                <Said seen={S.pos.openFor(minutes)} spoken={S.pos.openForSpoken(minutes)} />
              </span>
            )}
            <span className="pos-table-amount">{tableAmountText(orders)}</span>
            {unsent !== null && (
              // #1813: a dish nobody sent is the quietest wait: it counts after the total, on the
              // same line (the tile keeps its height), and warns past the slow mark. A tile too
              // narrow for the words shows only the time.
              <span
                className={`pos-table-time${unsent.slow ? ' is-slow' : ''} is-unsent`}
                data-testid="tile-unsent-wait"
              >
                <span aria-hidden="true" className="unsent-full">
                  {S.pos.unsentFor(unsent.minutes)}
                </span>
                <span aria-hidden="true" className="unsent-short">
                  {S.pos.unsentForShort(unsent.minutes)}
                </span>
                <span className="pos-sr">{S.pos.unsentForSpoken(unsent.minutes)}</span>
              </span>
            )}
          </span>
          {outDishes.length > 0 && (
            // #1903: in red, under the foot: which table has a dish that will not come.
            <span className="pos-table-out" data-testid="tile-sold-out">
              {S.pos.floor.soldOut(outDishes)}
            </span>
          )}
        </>
      )}
      {dimmedFor != null && (
        <span className="pos-table-initials" title={S.pos.floor.ofWaiter(dimmedFor)}>
          <span aria-hidden="true">{initialsOf(dimmedFor)}</span>
          <span className="pos-sr">{S.pos.floor.ofWaiter(dimmedFor)}</span>
        </span>
      )}
      {pick === 'target' && <span className="pos-sr">{S.pos.floor.pick.target}</span>}
      {/* #1923: a held or out-of-service table already says so in its pill, never "Ocupada" */}
      {pick === 'blocked' && mark === null && (
        <span className="pos-sr">{S.pos.floor.pick.taken}</span>
      )}
    </>
  );
}
