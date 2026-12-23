import { useShowBranch } from '../../shell/branch';
import { useId, useRef, useState } from 'react';
import {
  type ApiClient,
  type LocationRef,
  type StockItem,
  type StockMovement,
  type StorageArea,
} from '@tamal/api-client';
import { formatCentavos, S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { LocationPicker, useServerData } from '../admin/kit';
import {
  formatDelta,
  formatQty,
  groupStock,
  isLow,
  needsHint,
  type StockFilter,
  sortMovements,
  sumQty,
  totalValue,
} from './stock';

const T = S.erp.stock;

/** What the screen needs, whoever opens it: the manager's account or a PIN tablet. */
export interface StockAccess {
  api: ApiClient;
  locations: readonly LocationRef[];
  /** The sign-in behind `api` ended (`401`). A stable function. */
  onExpired: () => void;
  /** Movements carry costs: only a caller with `costing.read` reads them. */
  canSeeMovements: boolean;
}
const PAGE = 30;

const DAY = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
/** "2026-12-14" as "14 dic 2026", without the viewer's time zone moving the day. */
function day(iso: string): string {
  return DAY.format(new Date(`${iso}T12:00:00Z`)).replace(/\./g, '');
}

const money = (centavos: number | null | undefined) =>
  centavos === null || centavos === undefined ? null : formatCentavos(centavos);

/** One ingredient's ledger: the movements that add up to the number on its row. */
function Movements({
  item,
  access,
  place,
  onClose,
}: {
  item: StockItem;
  access: StockAccess;
  place: string;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const [shown, setShown] = useState(PAGE);
  const { data, failed, reload } = useServerData<StockMovement[]>(
    () =>
      api.listAll('listStockMovements', {
        query: { location_id: place, ingredient_id: item.ingredient_id },
      }),
    `${place}:${item.ingredient_id}`,
    onExpired,
    T.movementsError,
  );
  const rows = sortMovements(data ?? []);
  // What the movements themselves add up to, never the row's number copied over.
  const sum = sumQty(rows.map((m) => m.qty_delta));
  const unit = item.base_unit;
  return (
    <section className="stock-moves" aria-label={T.movementsTitle(item.name)}>
      <div className="stock-moves-head">
        <h4 className="stock-moves-title">{T.movementsTitle(item.name)}</h4>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          {T.close}
        </button>
      </div>
      {failed !== null && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {T.retry}
          </button>
        </div>
      )}
      {data === null && failed === null && (
        <p className="progress">
          <Spinner />
          {T.movementsLoading}
        </p>
      )}
      {data !== null && rows.length === 0 && <p className="hint">{T.movementsEmpty}</p>}
      {rows.length > 0 && (
        <>
          <table className="stock-table">
            <thead>
              <tr>
                <th scope="col">{T.colWhen}</th>
                <th scope="col">{T.colWhat}</th>
                <th scope="col" className="num">
                  {T.colQty}
                </th>
                <th scope="col" className="num">
                  {T.colValue}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((m) => (
                <tr key={m.id}>
                  <td>{day(m.business_date)}</td>
                  <td>
                    {T.kind[m.kind]}
                    {m.note !== null && m.note !== undefined && (
                      <span className="tablet-meta"> · {m.note}</span>
                    )}
                  </td>
                  <td className="num">{formatDelta(m.qty_delta, unit)}</td>
                  <td className="num">{money(m.value) ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">
            {rows.length > shown ? T.movementsShown(shown, rows.length) : ''}{' '}
            {sum !== null && T.movementsSum(formatQty(sum, unit))}
          </p>
          {rows.length > shown && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                setShown((n) => n + PAGE);
              }}
            >
              {T.movementsMore}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function Row({
  item,
  open,
  onToggle,
  access,
  place,
}: {
  item: StockItem;
  open: boolean;
  onToggle: () => void;
  access: StockAccess;
  place: string;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const unit = item.base_unit;
  const value = money(item.value);
  return (
    <li className={`stock-row stock-${item.status}`} data-status={item.status}>
      <button
        ref={button}
        type="button"
        className="stock-main"
        aria-expanded={open}
        aria-controls={`${id}-m`}
        onClick={onToggle}
      >
        <span className="tablet-what">
          <span className="tablet-name">{item.name}</span>{' '}
          <span className="tablet-meta">
            {item.min_qty === null || item.min_qty === undefined
              ? T.noMinimum
              : T.minimum(formatQty(item.min_qty, unit))}
            {value !== null && ` · ${T.value(value)}`}
          </span>
        </span>{' '}
        <span className="stock-qty">
          <span className="stock-on-hand">{T.onHand(formatQty(item.on_hand, unit))}</span>{' '}
          {item.status === 'below_min' && (
            <span className="chip chip-warn">{T.status.below_min}</span>
          )}
          {item.status === 'negative' && <span className="chip chip-bad">{T.status.negative}</span>}
        </span>
      </button>
      {needsHint(item.status) && <p className="stock-hint">{T.negativeHint}</p>}
      <div id={`${id}-m`}>
        {open &&
          // TODO: #851 the kitchen may read stock but not movements (`costing.read`); show them without costs once the API allows it.
          (access.canSeeMovements ? (
            <Movements
              item={item}
              access={access}
              place={place}
              onClose={() => {
                // "Cerrar" goes away with the panel: the keyboard goes back to the row.
                onToggle();
                button.current?.focus();
              }}
            />
          ) : (
            <p className="hint stock-moves">{T.movementsNoAccess}</p>
          ))}
      </div>
    </li>
  );
}

/** Stock by storage area: what is on hand, what it is worth, what is low, and why (#185). */
export function StockScreen({ access }: { access: StockAccess }) {
  const { api, locations, onExpired } = access;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  useShowBranch(locations.find((l) => l.id === place)?.name);
  const [filter, setFilter] = useState<StockFilter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const {
    data: loaded,
    failed,
    reload,
  } = useServerData<{ place: string; rows: StockItem[]; areas: StorageArea[] }>(
    async () => {
      const [rows, areas] = await Promise.all([
        api.listAll('listStock', { query: { location_id: place } }),
        api.listAll('listStorageAreas'),
      ]);
      return {
        place,
        rows,
        areas: areas.filter((a) => a.location_id === place && a.is_active !== false),
      };
    },
    place,
    onExpired,
    T.loadError,
  );
  // What was loaded for another place is not this place's stock: until its own answer comes,
  // the screen is loading (or says it failed), never showing the other place's numbers.
  const data = loaded !== null && loaded.place === place ? loaded : null;
  if (place === '') return <p className="notice">{T.noPlace}</p>;

  const rows = data?.rows ?? [];
  const low = rows.filter((r) => isLow(r.status)).length;
  const total = totalValue(rows);
  const groups = groupStock(rows, data?.areas ?? [], filter);

  return (
    <div className="stack admin-screen">
      <p className="hint">{T.intro}</p>
      <LocationPicker
        locations={locations}
        value={place}
        disabled={false}
        onChange={(id) => {
          setPlace(id);
          setOpenId(null);
        }}
      />
      {failed !== null && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {T.retry}
          </button>
        </div>
      )}
      {data === null && failed === null && (
        <p className="progress">
          <Spinner />
          {T.loading}
        </p>
      )}
      {data !== null && rows.length === 0 && <p className="lead">{T.empty}</p>}
      {rows.length > 0 && (
        <>
          <div className="stock-top">
            {total !== null && (
              <p className="stock-total">
                <span className="tablet-meta">{T.total}</span>
                <strong>{formatCentavos(total)}</strong>
              </p>
            )}
            <div className="row" role="group" aria-label={T.filters}>
              <button
                type="button"
                className="btn btn-outline"
                aria-pressed={filter === 'all'}
                onClick={() => {
                  setFilter('all');
                }}
              >
                {T.filterAll(rows.length)}
              </button>
              <button
                type="button"
                className="btn btn-outline"
                aria-pressed={filter === 'low'}
                onClick={() => {
                  setFilter('low');
                }}
              >
                {T.filterLow(low)}
              </button>
            </div>
          </div>
          {groups.length === 0 && <p className="lead">{T.emptyLow}</p>}
          {groups.map((g) => {
            const name = g.name ?? T.noArea;
            const gv = money(g.value);
            return (
              <section key={g.id ?? 'none'} className="admin-area">
                <div className="admin-area-head">
                  <h3 className="admin-area-name">{name}</h3>
                  {gv !== null && <span className="tablet-meta">{T.areaValue(gv)}</span>}
                </div>
                <ul className="tablet-list" aria-label={T.list(name)}>
                  {g.rows.map((r) => (
                    <Row
                      key={r.ingredient_id}
                      item={r}
                      open={openId === r.ingredient_id}
                      onToggle={() => {
                        setOpenId(openId === r.ingredient_id ? null : r.ingredient_id);
                      }}
                      access={access}
                      place={place}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
