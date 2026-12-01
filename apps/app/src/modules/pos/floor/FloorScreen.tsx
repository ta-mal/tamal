import type { Order, OrderChannel, Table } from '@tamal/api-client';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { type Floor, type FloorTable, q } from '../../../local/index';
import { useLocal, usePos, useSyncStatus } from '../../../local/react';
import { usePlace } from '../../ModulePlaceholder';
import { useUser } from '../../../session/useSession';
import { ScreenHeader } from '../../../shell/ScreenHeader';
import { es, formatCentavos } from '../../../strings';
import { Button } from '../../../ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../../../ui/States';
import { ToastSlot } from '../../../ui/ToastSlot';
import { useNow, useSayError, useWho } from '../hooks';
import { orderPath } from '../paths';
import { byAttention, filterAreas, filterOrders, openOrdersOf, summarize } from './floor';
import { ChooseOrderSheet, OpenTableSheet } from './FloorSheets';
import { OrderCard } from './OrderCard';
import { TableTile } from './TableTile';
import '../floor.css';

/** The two ways to sell with no table. Both open an order and go straight to it. */
function NewOrderButtons({
  busy,
  onNew,
}: {
  busy: boolean;
  onNew: (channel: OrderChannel) => void;
}) {
  return (
    <>
      <Button
        variant="primary"
        icon="bag"
        disabled={busy}
        onClick={() => {
          onNew('takeout');
        }}
      >
        {es.pos.floor.takeout}
      </Button>
      <Button
        icon="bolt"
        disabled={busy}
        onClick={() => {
          onNew('counter');
        }}
      >
        {es.pos.floor.counter}
      </Button>
    </>
  );
}

/** A number and what it counts: "2 de 9 mesas ocupadas". */
function Figure({ value, rest }: { value: string; rest: string }) {
  return (
    <span>
      <b className="num">{value}</b> {rest}
    </span>
  );
}

/**
 * The floor: what is happening in the restaurant right now. Every table by area with its
 * state, the orders with no table, and from a tablet on its side the list of open orders.
 * Tapping a free table opens an order for it; tapping a taken one goes to its order.
 *
 * It reads the local database only (`q.floor()`), so it is the same with no network, and an
 * order another device opened appears when the next pull saves it.
 */
export function FloorScreen() {
  const floor = useLocal(q.floor());
  const status = useSyncStatus();
  const place = usePlace();

  const ready = floor.data;
  // Nothing to show yet: the device is still fetching its first snapshot, or cannot.
  const waiting =
    ready?.areas.length === 0 &&
    openOrdersOf(ready).length === 0 &&
    (status === 'noData' || status === 'syncing');
  if (ready !== undefined && !waiting) return <FloorBody floor={ready} />;
  // The header is there from the first frame, so the screen has its name while it waits.
  return (
    <>
      <ScreenHeader title={es.modules.pos.sections.floor?.label ?? ''} subtitle={place} />
      {floor.error !== null ? (
        <ErrorState
          onRetry={() => {
            void floor.refetch();
          }}
        />
      ) : floor.data === undefined ? (
        <LoadingState />
      ) : status === 'noData' ? (
        <EmptyState icon="cloudOff" title={es.pos.floor.noDataTitle}>
          {es.pos.floor.noDataBody}
        </EmptyState>
      ) : (
        <LoadingState label={es.connection.syncingFirst} />
      )}
    </>
  );
}

function FloorBody({ floor }: { floor: Floor }) {
  const user = useUser();
  const place = usePlace();
  const pos = usePos();
  const navigate = useNavigate();
  const sayError = useSayError();
  const who = useWho();
  const now = useNow();

  const [areaId, setAreaId] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const [opening, setOpening] = useState<Table | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The state above is only painted a frame later: this stops the second of two fast taps.
  const saving = useRef(false);

  const filter = useMemo(
    () => ({
      // An area that was archived while it was chosen: back to every area.
      areaId: floor.areas.some(({ area }) => area.id === areaId) ? areaId : null,
      assignedTo: onlyMine ? user.id : null,
    }),
    [floor.areas, areaId, onlyMine, user.id],
  );
  const areas = useMemo(() => filterAreas(floor, filter), [floor, filter]);
  const elsewhere = useMemo(() => filterOrders(floor.elsewhere, filter), [floor, filter]);
  const summary = useMemo(() => summarize(floor), [floor]);
  const open = useMemo(
    () => byAttention(filterOrders(openOrdersOf(floor), filter)),
    [floor, filter],
  );
  const mine = useMemo(
    () => openOrdersOf(floor).filter((order) => order.assigned_to === user.id).length,
    [floor, user.id],
  );
  // Read from the live floor, so the sheet follows the table while it is open.
  const chosen =
    floor.areas.flatMap((area) => area.tables).find(({ table }) => table.id === choosing) ?? null;

  const goToOrder = useCallback(
    (order: Order) => {
      void navigate(orderPath(order.id));
    },
    [navigate],
  );

  /** Opens an order and goes to it. One at a time: two taps never open two orders. */
  const openOrder = (channel: OrderChannel, table: Table | null, guests: number | null) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    pos
      .openOrder({ channel, tableId: table?.id ?? null, guests })
      .then(goToOrder, sayError)
      .finally(() => {
        saving.current = false;
        setBusy(false);
        setOpening(null);
      });
  };

  const openTable = useCallback(
    (floorTable: FloorTable) => {
      const [first, second] = floorTable.orders;
      if (first === undefined) setOpening(floorTable.table);
      else if (second === undefined) goToOrder(first);
      else setChoosing(floorTable.table.id);
    },
    [goToOrder],
  );

  const occupied = es.pos.floor.occupied(summary.occupied, summary.tables);
  const shownTables = areas.reduce((count, area) => count + area.tables.length, 0);
  const newOrder = (channel: OrderChannel) => {
    openOrder(channel, null, null);
  };

  return (
    <>
      <ScreenHeader
        title={es.modules.pos.sections.floor?.label ?? ''}
        subtitle={place}
        actions={
          <div className="pos-floor-new">
            <NewOrderButtons busy={busy} onNew={newOrder} />
          </div>
        }
      />
      <div className="pos-floor">
        <div className="pos-floor-col">
          <div className="pos-floor-main">
            <div className="pos-floor-filters">
              <div className="chips" role="group" aria-label={es.pos.floor.areas}>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={filter.areaId === null}
                  onClick={() => {
                    setAreaId(null);
                  }}
                >
                  {es.pos.floor.allAreas} <small className="num">{summary.tables}</small>
                </button>
                {floor.areas.map(({ area, tables }) => (
                  <button
                    key={area.id}
                    type="button"
                    className="chip"
                    aria-pressed={filter.areaId === area.id}
                    onClick={() => {
                      setAreaId(area.id);
                    }}
                  >
                    {area.name} <small className="num">{tables.length}</small>
                  </button>
                ))}
                <span className="pos-chip-gap" aria-hidden="true" />
                <button
                  type="button"
                  className="chip"
                  aria-pressed={onlyMine}
                  onClick={() => {
                    setOnlyMine((before) => !before);
                  }}
                >
                  {es.pos.floor.mine} <small className="num">{mine}</small>
                </button>
              </div>
            </div>

            <p className="pos-floor-summary">
              <Figure {...occupied} />
              <span>
                <b className="num">{formatCentavos(summary.due)}</b> {es.pos.floor.due}
              </span>
              {summary.bills > 0 && <Figure {...es.pos.floor.bills(summary.bills)} />}
            </p>

            {onlyMine && shownTables === 0 && elsewhere.length === 0 ? (
              <div className="pos-empty">
                <b>{es.pos.floor.nothingMineTitle}</b>
                <span>{es.pos.floor.nothingMineBody}</span>
                <Button
                  onClick={() => {
                    setOnlyMine(false);
                  }}
                >
                  {es.pos.floor.showAll}
                </Button>
              </div>
            ) : (
              <>
                {floor.areas.length === 0 && (
                  <div className="pos-empty">
                    <b>{es.pos.floor.noAreasTitle}</b>
                    <span>{es.pos.floor.noAreasBody}</span>
                  </div>
                )}
                {areas.map(({ area, tables }) => {
                  // Counted on the whole area, not on what the filter leaves.
                  const all = floor.areas.find((each) => each.area.id === area.id)?.tables ?? [];
                  const free = all.filter((table) => table.orders.length === 0).length;
                  if (onlyMine && tables.length === 0) return null;
                  return (
                    <section key={area.id} className="pos-area" aria-labelledby={`area-${area.id}`}>
                      <div className="pos-area-head">
                        <h2 id={`area-${area.id}`}>{area.name}</h2>
                        <span>{es.pos.floor.free(free, all.length)}</span>
                      </div>
                      {tables.length === 0 ? (
                        <p className="pos-empty">{es.pos.floor.noTables}</p>
                      ) : (
                        <ul className="pos-tables">
                          {tables.map((floorTable) => (
                            <li key={floorTable.table.id}>
                              <TableTile
                                floorTable={floorTable}
                                now={now}
                                who={who}
                                onOpen={openTable}
                              />
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  );
                })}

                <section className="pos-area" aria-labelledby="area-elsewhere">
                  <div className="pos-area-head">
                    <h2 id="area-elsewhere">{es.pos.floor.elsewhere}</h2>
                    {elsewhere.length > 0 && (
                      <span>{es.pos.floor.elsewhereCount(elsewhere.length)}</span>
                    )}
                  </div>
                  {elsewhere.length === 0 ? (
                    <p className="pos-empty">{es.pos.floor.elsewhereEmpty}</p>
                  ) : (
                    <ul className="pos-cards">
                      {elsewhere.map((order) => (
                        <li key={order.id}>
                          <OrderCard order={order} now={now} who={who} onOpen={goToOrder} />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </div>

          {/* Messages: over the tables, clear of the two buttons under them and of the list beside. */}
          <ToastSlot />
        </div>

        <aside className="pos-floor-side" aria-labelledby="floor-open-orders">
          <div className="pos-side-head">
            <h2 id="floor-open-orders">{es.pos.floor.openOrders}</h2>
            <span className="num">{open.length}</span>
          </div>
          {open.length === 0 ? (
            <div className="pos-side-list">
              <div className="pos-empty">
                <b>{es.pos.floor.allFreeTitle}</b>
                <span>{es.pos.floor.allFreeBody}</span>
              </div>
            </div>
          ) : (
            <ul className="pos-side-list">
              {open.map((order) => (
                <li key={order.id}>
                  <OrderCard order={order} now={now} who={who} onOpen={goToOrder} />
                </li>
              ))}
            </ul>
          )}
          <dl className="pos-side-stats">
            <div>
              <dt>{es.pos.floor.statDue}</dt>
              <dd className="num">{formatCentavos(summary.due)}</dd>
            </div>
            <div>
              <dt>{es.pos.floor.statTables}</dt>
              <dd className="num">
                {es.pos.floor.statTablesValue(summary.occupied, summary.tables)}
              </dd>
            </div>
          </dl>
        </aside>
      </div>

      <div className="pos-floor-actions">
        <NewOrderButtons busy={busy} onNew={newOrder} />
      </div>

      <OpenTableSheet
        table={opening}
        busy={busy}
        onOpen={(table, guests) => {
          openOrder('dine_in', table, guests);
        }}
        onClose={() => {
          setOpening(null);
        }}
      />
      <ChooseOrderSheet
        // A table that went back to one order, or to none, has nothing to choose from.
        floorTable={chosen !== null && chosen.orders.length > 1 ? chosen : null}
        now={now}
        who={who}
        onOpen={goToOrder}
        onClose={() => {
          setChoosing(null);
        }}
      />
    </>
  );
}
