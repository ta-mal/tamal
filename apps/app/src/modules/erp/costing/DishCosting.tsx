import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DishCost, MenuCategory } from '@tamal/api-client';
import { S } from '../../../strings';
import { Spinner } from '../../../ui/Shell';
import type { AdminContextValue } from '../../admin/AdminContext';
import { LocationPicker, useServerData } from '../../admin/kit';
import './costing.css';
import { COST_SORTS, type CostSort, filterDishes, sortDishes } from './costing';
import { DishDetail } from './DishDetail';
import { DishRows } from './DishRows';

interface Loaded {
  /** The place these rows are for: a late answer of another place is never shown. */
  locationId: string;
  dishes: DishCost[];
  categories: MenuCategory[];
}

/**
 * The costing section "Costo por platillo" (#191): every dish ordered by what it leaves, the
 * ones above their target food cost marked, and a detail with where the cost comes from. The
 * numbers are the API's (`GET /v1/costing/dishes`); this screen only orders and filters them.
 */
export function DishCosting({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [text, setText] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [onlyOver, setOnlyOver] = useState(false);
  const [sort, setSort] = useState<CostSort>('margin-desc');
  const [view, setView] = useState<'list' | 'table'>('list');
  const [open, setOpen] = useState<DishCost | null>(null);
  // The dish whose detail was just closed: the keyboard goes back to its row.
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => {
    if (open !== null || back === null) return;
    document.querySelector<HTMLElement>(`[data-dish="${back}"]`)?.focus();
    setBack(null);
  }, [open, back]);

  const fetchAll = useCallback(async (): Promise<Loaded> => {
    const [dishes, categories] = await Promise.all([
      api.listAll('listDishCosts', { query: { location_id: locationId } }),
      // The filter is a help: the list still works if the categories can't be read.
      api.listAll('listMenuCategories').catch((): MenuCategory[] => []),
    ]);
    return { dishes, categories, locationId };
  }, [api, locationId]);
  const { data, failed, reload } = useServerData(
    fetchAll,
    locationId,
    onExpired,
    S.dishCosts.loadError,
  );

  const shown = useMemo(
    () =>
      data === null
        ? []
        : sortDishes(filterDishes(data.dishes, { text, categoryId, onlyOver }), sort),
    [data, text, categoryId, onlyOver, sort],
  );
  const categoryNames = useMemo(
    () => new Map((data?.categories ?? []).map((c) => [c.id, c.name])),
    [data],
  );
  const T = S.dishCosts;

  if (locationId === '') return <p className="hint">{T.noPlace}</p>;

  if (open !== null) {
    return (
      <DishDetail
        admin={admin}
        locationId={locationId}
        dish={open}
        onBack={() => {
          setBack(open.menu_item_id);
          setOpen(null);
        }}
      />
    );
  }

  return (
    <div className="stack costing">
      <LocationPicker
        locations={locations}
        value={locationId}
        disabled={false}
        onChange={(id) => {
          setLocationId(id);
          setCategoryId('');
        }}
      />
      {failed !== null ? (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {T.retry}
          </button>
        </div>
      ) : data?.locationId !== locationId ? (
        <p className="hint costing-loading" role="status">
          <Spinner /> {T.loading}
        </p>
      ) : (
        <>
          <div className="costing-toolbar">
            <div className="field">
              <label htmlFor="costing-search">{T.search}</label>
              <input
                id="costing-search"
                type="search"
                autoComplete="off"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="costing-category">{T.category}</label>
              <select
                id="costing-category"
                value={categoryId}
                onChange={(e) => {
                  setCategoryId(e.target.value);
                }}
              >
                <option value="">{T.allCategories}</option>
                {data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="costing-sort">{T.sortBy}</label>
              <select
                id="costing-sort"
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value as CostSort);
                }}
              >
                {COST_SORTS.map((s) => (
                  <option key={s} value={s}>
                    {T.sorts[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="costing-bar">
            <label className="costing-check">
              <input
                type="checkbox"
                checked={onlyOver}
                onChange={(e) => {
                  setOnlyOver(e.target.checked);
                }}
              />
              {T.onlyOver}
            </label>
            <div className="menu-tabs" role="group" aria-label={T.viewLabel}>
              {(['list', 'table'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  className="menu-tab"
                  aria-pressed={view === v}
                  onClick={() => {
                    setView(v);
                  }}
                >
                  {v === 'list' ? T.viewList : T.viewTable}
                </button>
              ))}
            </div>
          </div>
          <p className="hint" aria-live="polite">
            {T.count(shown.length, data.dishes.length)}
          </p>
          {data.dishes.length === 0 ? (
            <p className="hint">{T.empty}</p>
          ) : shown.length === 0 ? (
            <p className="hint">{T.emptyFilter}</p>
          ) : (
            <DishRows rows={shown} view={view} categoryNames={categoryNames} onOpen={setOpen} />
          )}
        </>
      )}
    </div>
  );
}
