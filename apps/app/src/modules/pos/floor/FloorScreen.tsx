import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocalCatalog, useVoidInfo } from '../../../local/orderStore';
import { soldOutSentDishes } from '../../../local/soldOutSent';
import { useLocalFloor, useSyncState } from '../../../local/store';
import type { Floor, FloorTable } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import type { OrderTarget } from '../useOrderActions';
import { usePosContext } from '../PosContext';
import { filterAreas, openOrdersOf, openTablesOldestFirst, summarize } from './floor';
import { keepArea, keptArea } from './areaKept';
import { ClosedChecks } from './ClosedChecks';
import { ElsewhereSection } from './ElsewhereSection';
import { FloorModes, type FloorMode } from './FloorModes';
import { FloorSheet, type Picked } from './FloorSheet';
import { NewOrderButtons } from './NewOrderButtons';
import { OpenTables } from './OpenTables';
import { PickupRow } from './PickupRow';
import { TableTile } from './TableTile';
import { freeCount, seatable } from './tableMarkView';
import { useFreeTableMarks } from './useFreeTableMarks';
import { takeoutsReadyFirst } from './takeoutCard';
import { WaitingLine } from '../../../shell/WaitingLine';
import { JoinNotice, useFloorJoinWatch, useJoinNotice, useSentTwiceWatch } from './JoinNotice';
import { TwoBillsBand } from './TwoBillsBand';
import { heldBy, isFree, mineFirst } from './tableActions';
import { useFloorActions } from './useFloorActions';
import { useAutoJoin } from './useJoinBills';
import { KitchenPaceChip } from './KitchenPaceChip';
import { useNow } from './useNow';
import { WaiterStrip } from './WaiterStrip';
import { useWorkingWaiters } from './useWorkingWaiters';
import { tablesOfWaiter, waiterChips } from './waiterWaits';
import '../floor.css';
import '../floorPhone.css';
import '../floorFit.css';
import '../floorMove.css';
import '../floorLetra.css';
import '../floorAreas.css';

/** #1242: who chose "Todas" (true) or "Mis mesas" (false), kept while the app stays open. */
const CHOSEN = new Map<string, FloorMode>();

export { useNow };

/**
 * The floor: what is happening in the restaurant right now. Every table by area with its
 * state, and the orders that have no table. Tapping a table shows its order card.
 *
 * It reads the local database only, so it is the same with no network, and an order another
 * device opened appears when the next pull saves it.
 */
export function FloorScreen({
  onOrder,
  toKitchen,
}: {
  onOrder: (target: OrderTarget) => void;
  /** #1915: the manager's kitchen chip opens Cocina; none: the chip only reads. */
  toKitchen?: (() => void) | undefined;
}) {
  const { floor, failed, current } = useLocalFloor();
  const { hasSnapshot, phase } = useSyncState();
  if (floor === null && !failed) {
    return (
      <p className="pos-status" role="status">
        {S.pos.floor.loading}
      </p>
    );
  }
  const empty = floor === null || (floor.areas.length === 0 && floor.elsewhere.length === 0);
  // A tablet that never got its first snapshot has no floor, which is not "no tables".
  if (empty && hasSnapshot !== true) {
    return phase === 'snapshot' ? (
      <p className="pos-status" role="status">
        {S.pos.floor.loading}
      </p>
    ) : (
      <div className="pos-empty" role="status">
        <b>{S.pos.floor.noDataTitle}</b>
        <span>{S.pos.floor.noDataBody}</span>
      </div>
    );
  }
  if (floor === null) {
    return (
      <div className="pos-empty" role="status">
        <b>{S.pos.floor.readFailedTitle}</b>
        <span>{S.pos.floor.readFailedBody}</span>
      </div>
    );
  }
  // TM-2025: no sync cycle is running and the floor is a read of the data as it is now.
  return (
    <FloorBody
      floor={floor}
      settled={current && phase === 'idle'}
      onOrder={onOrder}
      toKitchen={toKitchen}
    />
  );
}

function FloorBody({
  floor,
  settled,
  onOrder,
  toKitchen,
}: {
  floor: Floor;
  settled: boolean;
  onOrder: (target: OrderTarget) => void;
  toKitchen: (() => void) | undefined;
}) {
  const now = useNow();
  const { catalog } = useLocalCatalog();
  const [picked, setPicked] = useState<Picked | null>(null);
  const idBase = useId();
  const pos = usePosContext();
  const staffId = pos?.staffId ?? null;
  // TM-2253: the area chip lasts while the same person stays signed in (the floor is mounted
  // again after every order); a new sign-in or another person starts on every area.
  const sessionId = pos?.pinSession?.id ?? null;
  const [areaId, setAreaIdState] = useState<string | null>(() => keptArea(staffId, sessionId));
  const setAreaId = (next: string | null) => {
    keepArea(staffId, sessionId, next);
    setAreaIdState(next);
  };
  const allTables = useMemo(() => floor.areas.flatMap((each) => each.tables), [floor.areas]);
  // #1242: "Mis mesas" is the view of whoever holds a table; a cashier or a manager with none
  // sees them all. The person's own choice wins, and is kept while the app stays open (the floor
  // is mounted again after every order). TM-1890: "Abiertas" is a third choice, kept the same way.
  const holdsAny = staffId !== null && allTables.some((each) => heldBy(each, staffId));
  const [choice, setChoice] = useState<FloorMode | null>(() =>
    staffId === null ? null : (CHOSEN.get(staffId) ?? null),
  );
  const view = choice ?? (holdsAny ? 'mine' : 'all');
  const showAll = view === 'all';
  const choose = (mode: FloorMode) => {
    if (staffId !== null) CHOSEN.set(staffId, mode);
    setChoice(mode);
  };

  const who = useCallback((staffId: string) => floor.names[staffId] ?? null, [floor.names]);
  const areas = useMemo(() => filterAreas(floor, areaId), [floor, areaId]);
  const actions = useFloorActions({
    floor,
    who,
    weightItems: catalog?.weightItems,
    offMenuItems: catalog?.offMenuItems,
    onOrder,
  });
  // #1923: a free table's "⋯" (apartar, fuera de servicio) and the question before a marked one.
  const marks = useFreeTableMarks({ floor, now, onOrder });
  const askMarked = marks.ask;
  const joinNotice = useJoinNotice(floor);
  useAutoJoin(floor, { onNotice: joinNotice.joined });
  useFloorJoinWatch(floor, pos?.deviceId ?? null, joinNotice.joinedOnFloor);
  useSentTwiceWatch(floor, pos?.deviceId ?? null, joinNotice.sentTwice);
  // Picking a table to move an order to (#1263): every area's free tables are in the first
  // screen, so "Mis mesas" gives way to the whole floor while it lasts.
  const moving = actions.moving;
  // #1813: a manager (`pos.void`, as the server's /v1/me says) sees a chip per waiter with the
  // longest wait; tapping one shows only that waiter's tables. Waiters get no strip.
  const mayWatch = pos?.permissions.includes('pos.void') === true;
  const waitOptions = useMemo(
    () => ({ stations: floor.stations, kitchen: floor.kitchen, served: actions.held }),
    [floor.stations, floor.kitchen, actions.held],
  );
  // TM-1948: waiters who signed in today show too, "Pepe · 0", when they hold no table.
  const working = useWorkingWaiters(mayWatch);
  const chips = useMemo(
    () => (mayWatch ? waiterChips(floor, now, waitOptions, working) : []),
    [mayWatch, floor, now, waitOptions, working],
  );
  const [waiterId, setWaiterId] = useState<string | null>(null);
  // A waiter whose last table closed while chosen: back to every table.
  const watched =
    !moving && waiterId !== null && chips.some((chip) => chip.staffId === waiterId)
      ? waiterId
      : null;
  // TM-1948: a chosen waiter with no table says so, where the tables would be.
  const watchedIdle =
    watched === null ? undefined : chips.find((c) => c.staffId === watched && c.idle);
  // TM-1890: "Abiertas" gives way to a waiter's tables while one is chosen, like "Mis mesas".
  const listOpen = view === 'open' && !moving && watched === null;
  const listAll = showAll || moving || watched !== null || listOpen;
  const openTables = useMemo(() => openTablesOldestFirst(areas), [areas]);
  const openCount = useMemo(() => openTablesOldestFirst(floor.areas).length, [floor.areas]);
  const mine = useMemo(
    () =>
      listAll || staffId === null
        ? []
        : mineFirst(
            areas.flatMap((each) => each.tables),
            staffId,
          ),
    [listAll, staffId, areas],
  );
  const mineIds = useMemo(() => new Set(mine.map((each) => each.table.id)), [mine]);
  // An area archived while it was chosen: back to every area.
  const chosenArea = floor.areas.some(({ area }) => area.id === areaId) ? areaId : null;
  // Where the areas are one row that scrolls sideways (a short phone), the chosen chip is brought
  // into view, so the kept area is never hidden behind the swipe.
  const areasRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (chosenArea === null) return;
    areasRef.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [chosenArea]);
  const summary = useMemo(() => summarize(floor), [floor]);
  // #1535: under "Mis mesas" the line counts only her tables and what her orders still owe.
  const shown = useMemo(
    () => (listAll ? summary : summarize(floor, staffId)),
    [listAll, summary, floor, staffId],
  );
  const { timeZone } = useVoidInfo();
  // #1600: ready bags first and always shown; each card's kitchen state is the tile's rule.
  const kitchenOptions = useMemo(
    () => ({ stations: floor.stations, kitchen: floor.kitchen, served: actions.held }),
    [floor.stations, floor.kitchen, actions.held],
  );
  const { ordered: elsewhere, shown: elsewhereShown } = useMemo(
    () => takeoutsReadyFirst(floor.elsewhere, now, kitchenOptions),
    [floor.elsewhere, now, kitchenOptions],
  );
  const open = useMemo(() => openOrdersOf(floor).length, [floor]);
  const occupied = listAll
    ? S.pos.floor.occupied(summary.occupied, summary.tables)
    : S.pos.floor.occupiedMine(shown.occupied);

  const openTable = useCallback(
    (floorTable: FloorTable) => {
      const [first, second] = floorTable.orders;
      // TM-1830: a table another table's bill took in opens that bill, never an empty order.
      if (first === undefined && floorTable.joinedInto !== undefined) {
        const { order, table } = floorTable.joinedInto;
        onOrder({ orderId: order.id, tableId: table.id, tableLabel: table.label });
        return;
      }
      // A free table goes straight to the menu (design 5.1, ERMO 2026-12-19, #1134): the order
      // exists at the first dish, and the guests are an optional row of chips inside it.
      if (first === undefined) {
        // #1923: held or out of service: it asks first ("¿Sentar aquí de todos modos?").
        if (askMarked(floorTable)) return;
        onOrder({
          orderId: null,
          tableId: floorTable.table.id,
          tableLabel: floorTable.table.label,
        });
        return;
      }
      // An occupied table with one order goes straight to it (design 5.1, #1166): the tile
      // already shows what the preview sheet did, and the cashier's Cobrar is on the order
      // screen, the same two taps from here. Only a table with several orders asks which.
      if (second === undefined) {
        onOrder({
          orderId: first.id,
          tableId: floorTable.table.id,
          tableLabel: floorTable.table.label,
        });
        return;
      }
      setPicked({ kind: 'table', tableId: floorTable.table.id });
    },
    [onOrder, askMarked],
  );

  const { moveTo } = actions;
  const renderTile = (floorTable: FloorTable) => {
    const first = floorTable.orders[0];
    const holder = first === undefined ? null : who(first.assigned_to);
    // Another waiter's table, while "Mis mesas" is on: dimmed, with their initials (design 3).
    const dimmed =
      !listAll && staffId !== null && first !== undefined && !heldBy(floorTable, staffId)
        ? (holder ?? '?')
        : null;
    return (
      <li key={floorTable.table.id}>
        <TableTile
          floorTable={floorTable}
          now={now}
          who={who}
          onOpen={moving ? moveTo : openTable}
          onActions={
            first !== undefined
              ? actions.open
              : // #1923: a free table's "⋯"; a table joined to another (TM-1830) has none
                !moving && marks.mayMark && isFree(floorTable)
                ? marks.open
                : undefined
          }
          dimmedFor={dimmed}
          pick={moving ? (seatable(floorTable) ? 'target' : 'blocked') : null}
          stations={floor.stations}
          kitchen={floor.kitchen}
          held={actions.held}
          onServed={actions.serve}
          onSendHeld={actions.sendHeld}
          soldOut={floor.soldOut}
        />
        {floorTable.orders.length > 1 && !moving && (
          <TwoBillsBand
            label={floorTable.table.label}
            count={floorTable.orders.length}
            {...actions.bandOf(floorTable.orders)}
            onJoin={() => {
              actions.join(floorTable.orders);
            }}
          />
        )}
      </li>
    );
  };

  return (
    <div
      className={`pos-floor${moving ? ' is-picking' : ''}`}
      data-settled={settled ? 'true' : 'false'}
    >
      {actions.node}
      {marks.node}
      <JoinNotice text={joinNotice.text} />
      <WaitingLine />
      <NewOrderButtons onOrder={onOrder} />

      <div className="pos-floor-filters">
        <FloorModes
          shown={listOpen ? 'open' : listAll ? 'all' : 'mine'}
          openCount={openCount}
          onChoose={choose}
        />
        <div ref={areasRef} className="pos-floor-areas" role="group" aria-label={S.pos.floor.areas}>
          <button
            type="button"
            className="pos-chip"
            aria-pressed={chosenArea === null}
            onClick={() => {
              setAreaId(null);
            }}
          >
            {S.pos.floor.allAreas} <small>{summary.tables}</small>
          </button>
          {floor.areas.map(({ area, tables }) => (
            <button
              key={area.id}
              type="button"
              className="pos-chip"
              aria-pressed={chosenArea === area.id}
              onClick={() => {
                setAreaId(area.id);
              }}
            >
              {area.name} <small>{tables.length}</small>
            </button>
          ))}
        </div>
      </div>

      {mayWatch && !moving && (
        <WaiterStrip
          chips={chips}
          chosen={watched}
          onChoose={setWaiterId}
          kitchen={<KitchenPaceChip stations={floor.stations ?? []} now={now} onOpen={toKitchen} />}
        />
      )}

      <p className="pos-floor-summary">
        <span>
          <b>{occupied.figure}</b> {occupied.rest}
        </span>
        <span>
          <b>{formatCentavos(shown.due)}</b> {S.pos.floor.due}
        </span>
        {shown.bills > 0 && <span>{S.pos.floor.bills(shown.bills)}</span>}
      </p>

      {/* #1817: paid take-outs waiting for "Entregar", near the top; hidden while choosing a table. */}
      {!moving && <PickupRow now={now} kitchen={kitchenOptions} onOrder={onOrder} />}

      {floor.areas.length === 0 && (
        <div className="pos-empty">
          <b>{S.pos.floor.noAreasTitle}</b>
          <span>{S.pos.floor.noAreasBody}</span>
        </div>
      )}
      {listOpen && <OpenTables tables={openTables} now={now} who={who} onOpen={openTable} />}
      {mine.length > 0 && (
        <section className="pos-area pos-mine" aria-labelledby={`${idBase}-mine`}>
          <div className="pos-area-head">
            <h3 id={`${idBase}-mine`}>{S.pos.floor.mine}</h3>
            <span>{S.pos.floor.mineHint(mine.length)}</span>
          </div>
          <ul className="pos-tables">{mine.map(renderTile)}</ul>
        </section>
      )}
      {watchedIdle !== undefined && (
        <p className="pos-detail-empty" data-testid="waiter-no-tables">
          {S.pos.floor.waiterNoTables(watchedIdle.name)}
        </p>
      )}
      {(listOpen ? [] : areas).map(({ area, tables: inArea }) => {
        // #1813: one waiter chosen: only their tables, the longest wait first.
        const tables =
          watched === null ? inArea : tablesOfWaiter(inArea, watched, now, waitOptions);
        if (watched !== null && tables.length === 0) return null;
        // #1923: a held or out-of-service table is not free to seat.
        const free = freeCount(tables);
        // Each table appears once: the ones in "Mis mesas" are not here again.
        const rest = tables.filter((each) => !mineIds.has(each.table.id));
        if (rest.length === 0 && tables.length > 0) return null;
        return (
          <section key={area.id} className="pos-area" aria-labelledby={`${idBase}-${area.id}`}>
            <div className="pos-area-head">
              <h3 id={`${idBase}-${area.id}`}>{area.name}</h3>
              {watched === null && <span>{S.pos.floor.free(free, tables.length)}</span>}
            </div>
            {tables.length === 0 ? (
              <p className="pos-detail-empty">{S.pos.floor.noTables}</p>
            ) : (
              <ul className="pos-tables">{rest.map(renderTile)}</ul>
            )}
          </section>
        );
      })}

      {(floor.areas.length > 0 || open > 0) && (
        <ElsewhereSection
          elsewhere={elsewhere}
          shownCount={elsewhereShown}
          now={now}
          who={who}
          kitchenOptions={kitchenOptions}
          weightItems={catalog?.weightItems}
          timeZone={timeZone}
          labelId={`${idBase}-elsewhere`}
          outDishes={
            floor.soldOut === undefined
              ? undefined
              : (order) => soldOutSentDishes([order], floor.soldOut ?? new Set(), floor.kitchen)
          }
          onPick={(chosen) => {
            setPicked({ kind: 'order', orderId: chosen.id });
          }}
        />
      )}

      <ClosedChecks onOrder={onOrder} names={floor.names} />

      <FloorSheet
        picked={picked}
        floorTables={allTables}
        elsewhere={floor.elsewhere}
        now={now}
        who={who}
        weightItems={catalog?.weightItems}
        onClose={() => {
          setPicked(null);
        }}
        onOrder={onOrder}
        onSeat={
          actions.seat === undefined
            ? undefined
            : (order) => {
                setPicked(null);
                actions.seat?.(order);
              }
        }
        hasFreeTable={allTables.some(seatable)}
      />
    </div>
  );
}
