import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useLocalCatalog, useVoidInfo } from '../../../local/orderStore';
import { pickupClock } from '../../../local/pickupView';
import { useLocalFloor, useSyncState } from '../../../local/store';
import type { Floor, FloorTable } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import type { OrderTarget } from '../useOrderActions';
import { usePosContext } from '../PosContext';
import { filterAreas, openOrdersOf, summarize } from './floor';
import { ClosedChecks } from './ClosedChecks';
import { FloorSheet, type Picked } from './FloorSheet';
import { OrderCard } from './OrderCard';
import { TableTile } from './TableTile';
import { freeCount, seatable } from './tableMarkView';
import { useFreeTableMarks } from './useFreeTableMarks';
import { dishSummary, takeoutKitchen, takeoutsReadyFirst } from './takeoutCard';
import { WaitingLine } from '../../../shell/WaitingLine';
import { JoinNotice, useFloorJoinWatch, useJoinNotice } from './JoinNotice';
import { TwoBillsBand } from './TwoBillsBand';
import { heldBy, isFree, mineFirst } from './tableActions';
import { useFloorActions } from './useFloorActions';
import { useAutoJoin } from './useJoinBills';
import { WaiterStrip } from './WaiterStrip';
import { useWorkingWaiters } from './useWorkingWaiters';
import { tablesOfWaiter, waiterChips } from './waiterWaits';
import '../floor.css';
import '../floorPhone.css';
import '../floorFit.css';
import '../floorMove.css';

/** #1242: who chose "Todas" (true) or "Mis mesas" (false), kept while the app stays open. */
const CHOSEN = new Map<string, boolean>();

/**
 * The device's clock, read again every `stepMs` and whenever the app comes back to the front.
 * For what is shown as time passed ("25 min"): one timer for the screen, not one per table.
 */
export function useNow(stepMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
    };
    const timer = setInterval(tick, stepMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [stepMs]);
  return now;
}

/**
 * The floor: what is happening in the restaurant right now. Every table by area with its
 * state, and the orders that have no table. Tapping a table shows its order card.
 *
 * It reads the local database only, so it is the same with no network, and an order another
 * device opened appears when the next pull saves it.
 */
export function FloorScreen({ onOrder }: { onOrder: (target: OrderTarget) => void }) {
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
  return <FloorBody floor={floor} settled={current && phase === 'idle'} onOrder={onOrder} />;
}

function FloorBody({
  floor,
  settled,
  onOrder,
}: {
  floor: Floor;
  settled: boolean;
  onOrder: (target: OrderTarget) => void;
}) {
  const now = useNow();
  const { catalog } = useLocalCatalog();
  const [areaId, setAreaId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [allElsewhere, setAllElsewhere] = useState(false);
  const idBase = useId();
  const pos = usePosContext();
  const staffId = pos?.staffId ?? null;
  const allTables = useMemo(() => floor.areas.flatMap((each) => each.tables), [floor.areas]);
  // #1242: "Mis mesas" is the view of whoever holds a table; a cashier or a manager with none
  // sees them all. The person's own choice wins, and is kept while the app stays open (the floor
  // is mounted again after every order).
  const holdsAny = staffId !== null && allTables.some((each) => heldBy(each, staffId));
  const [choice, setChoice] = useState<boolean | null>(() =>
    staffId === null ? null : (CHOSEN.get(staffId) ?? null),
  );
  const showAll = choice ?? !holdsAny;
  const choose = (all: boolean) => {
    if (staffId !== null) CHOSEN.set(staffId, all);
    setChoice(all);
  };

  const who = useCallback((staffId: string) => floor.names[staffId] ?? null, [floor.names]);
  const areas = useMemo(() => filterAreas(floor, areaId), [floor, areaId]);
  const actions = useFloorActions({
    floor,
    who,
    weightItems: catalog?.weightItems,
    onOrder,
  });
  // #1923: a free table's "⋯" (apartar, fuera de servicio) and the question before a marked one.
  const marks = useFreeTableMarks({ floor, now, onOrder });
  const askMarked = marks.ask;
  const joinNotice = useJoinNotice(floor);
  useAutoJoin(floor, { onNotice: joinNotice.joined });
  useFloorJoinWatch(floor, pos?.deviceId ?? null, joinNotice.joinedOnFloor);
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
  const listAll = showAll || moving || watched !== null;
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
      <div className="pos-floor-new" role="group" aria-label={S.pos.floor.newOrder}>
        <button
          type="button"
          className="pos-new"
          onClick={() => {
            onOrder({ orderId: null, tableId: null, channel: 'takeout' });
          }}
        >
          <Icon name="bag" />
          {S.pos.floor.newTakeout}
        </button>
        <button
          type="button"
          className="pos-new"
          onClick={() => {
            onOrder({ orderId: null, tableId: null, channel: 'counter' });
          }}
        >
          <Icon name="bolt" />
          {S.pos.floor.newQuickSale}
        </button>
      </div>

      <div className="pos-floor-filters">
        {/* "Mis mesas / Todas" shares the areas' row (a phone's row scrolls sideways): one row
            before the first table, not two. */}
        <div className="pos-floor-mode" role="group" aria-label={S.pos.floor.show}>
          <button
            type="button"
            className="pos-chip"
            aria-pressed={!listAll}
            onClick={() => {
              choose(false);
            }}
          >
            {S.pos.floor.mine}
          </button>
          <button
            type="button"
            className="pos-chip"
            aria-pressed={listAll}
            onClick={() => {
              choose(true);
            }}
          >
            {S.pos.floor.everyone}
          </button>
        </div>
        <div className="pos-floor-areas" role="group" aria-label={S.pos.floor.areas}>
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

      {mayWatch && !moving && <WaiterStrip chips={chips} chosen={watched} onChoose={setWaiterId} />}

      <p className="pos-floor-summary">
        <span>
          <b>{occupied.figure}</b> {occupied.rest}
        </span>
        <span>
          <b>{formatCentavos(shown.due)}</b> {S.pos.floor.due}
        </span>
        {shown.bills > 0 && <span>{S.pos.floor.bills(shown.bills)}</span>}
      </p>

      {floor.areas.length === 0 && (
        <div className="pos-empty">
          <b>{S.pos.floor.noAreasTitle}</b>
          <span>{S.pos.floor.noAreasBody}</span>
        </div>
      )}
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
      {areas.map(({ area, tables: inArea }) => {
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
        <section
          className={`pos-area pos-elsewhere${elsewhere.length > 0 ? ' has-orders' : ''}${allElsewhere ? ' is-all' : ''}`}
          aria-labelledby={`${idBase}-elsewhere`}
        >
          <div className="pos-area-head">
            <h3 id={`${idBase}-elsewhere`}>{S.pos.floor.elsewhere}</h3>
            {elsewhere.length > 0 && <span>{S.pos.floor.elsewhereCount(elsewhere.length)}</span>}
            {/* #1300: the list shows the first two cards (CSS), one row, so the tables stay in the
                first screen; this button, in the head so it takes no row, opens the rest in place
                and is there only past two. */}
            {elsewhere.length > elsewhereShown && (
              <button
                type="button"
                className="btn btn-outline pos-elsewhere-all"
                aria-expanded={allElsewhere}
                onClick={() => {
                  setAllElsewhere(!allElsewhere);
                }}
              >
                {allElsewhere
                  ? S.pos.floor.elsewhereFewer
                  : S.pos.floor.elsewhereAll(elsewhere.length)}
              </button>
            )}
          </div>
          {elsewhere.length === 0 ? (
            <p className="pos-detail-empty">{S.pos.floor.elsewhereEmpty}</p>
          ) : (
            <ul className="pos-card-list">
              {elsewhere.map((order, index) => (
                <li key={order.id} className={index >= elsewhereShown ? 'is-folded' : undefined}>
                  <OrderCard
                    order={order}
                    now={now}
                    who={who}
                    wait={takeoutKitchen(order, now, kitchenOptions)}
                    summary={dishSummary(order, catalog?.weightItems)}
                    pickup={pickupClock(order, timeZone)}
                    onOpen={(chosen) => {
                      setPicked({ kind: 'order', orderId: chosen.id });
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <ClosedChecks onOrder={onOrder} />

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
