import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useLocalCatalog } from '../../../local/orderStore';
import { useLocalFloor, useSyncState } from '../../../local/store';
import type { Floor, FloorTable } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import type { OrderTarget } from '../useOrderActions';
import { byAttention, filterAreas, openOrdersOf, summarize } from './floor';
import { ClosedChecks } from './ClosedChecks';
import { FloorSheet, type Picked } from './FloorSheet';
import { OrderCard } from './OrderCard';
import { TableTile } from './TableTile';
import '../floor.css';
import '../floorPhone.css';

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
  const { floor, failed } = useLocalFloor();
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
  return <FloorBody floor={floor} onOrder={onOrder} />;
}

function FloorBody({ floor, onOrder }: { floor: Floor; onOrder: (target: OrderTarget) => void }) {
  const now = useNow();
  const { catalog } = useLocalCatalog();
  const [areaId, setAreaId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const idBase = useId();

  const who = useCallback((staffId: string) => floor.names[staffId] ?? null, [floor.names]);
  const areas = useMemo(() => filterAreas(floor, areaId), [floor, areaId]);
  // An area archived while it was chosen: back to every area.
  const chosenArea = floor.areas.some(({ area }) => area.id === areaId) ? areaId : null;
  const summary = useMemo(() => summarize(floor), [floor]);
  const allTables = useMemo(() => floor.areas.flatMap((each) => each.tables), [floor.areas]);
  const elsewhere = useMemo(() => byAttention(floor.elsewhere), [floor.elsewhere]);
  const open = useMemo(() => openOrdersOf(floor).length, [floor]);
  const occupied = S.pos.floor.occupied(summary.occupied, summary.tables);

  const openTable = useCallback(
    (floorTable: FloorTable) => {
      const [first, second] = floorTable.orders;
      // A free table goes straight to the menu (design 5.1, ERMO 2026-12-19, #1134): the order
      // exists at the first dish, and the guests are an optional row of chips inside it.
      if (first === undefined) {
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
    [onOrder],
  );

  return (
    <div className="pos-floor">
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

      <div className="pos-floor-filters" role="group" aria-label={S.pos.floor.areas}>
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

      <p className="pos-floor-summary">
        <span>
          <b>{occupied.figure}</b> {occupied.rest}
        </span>
        <span>
          <b>{formatCentavos(summary.due)}</b> {S.pos.floor.due}
        </span>
        {summary.bills > 0 && <span>{S.pos.floor.bills(summary.bills)}</span>}
      </p>

      {floor.areas.length === 0 && (
        <div className="pos-empty">
          <b>{S.pos.floor.noAreasTitle}</b>
          <span>{S.pos.floor.noAreasBody}</span>
        </div>
      )}
      {areas.map(({ area, tables }) => {
        const free = tables.filter((table) => table.orders.length === 0).length;
        return (
          <section key={area.id} className="pos-area" aria-labelledby={`${idBase}-${area.id}`}>
            <div className="pos-area-head">
              <h3 id={`${idBase}-${area.id}`}>{area.name}</h3>
              <span>{S.pos.floor.free(free, tables.length)}</span>
            </div>
            {tables.length === 0 ? (
              <p className="pos-detail-empty">{S.pos.floor.noTables}</p>
            ) : (
              <ul className="pos-tables">
                {tables.map((floorTable) => (
                  <li key={floorTable.table.id}>
                    <TableTile floorTable={floorTable} now={now} who={who} onOpen={openTable} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      {(floor.areas.length > 0 || open > 0) && (
        <section className="pos-area" aria-labelledby={`${idBase}-elsewhere`}>
          <div className="pos-area-head">
            <h3 id={`${idBase}-elsewhere`}>{S.pos.floor.elsewhere}</h3>
            {elsewhere.length > 0 && <span>{S.pos.floor.elsewhereCount(elsewhere.length)}</span>}
          </div>
          {elsewhere.length === 0 ? (
            <p className="pos-detail-empty">{S.pos.floor.elsewhereEmpty}</p>
          ) : (
            <ul className="pos-card-list">
              {elsewhere.map((order) => (
                <li key={order.id}>
                  <OrderCard
                    order={order}
                    now={now}
                    who={who}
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
      />
    </div>
  );
}
