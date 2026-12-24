import { useShowBranch } from '../../../shell/branch';
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { DishCost, MenuCategory } from '@tamal/api-client';
import { S } from '../../../strings';
import { Spinner } from '../../../ui/Shell';
import type { AdminContextValue } from '../../admin/AdminContext';
import { useServerData } from '../../admin/kit';
import './costing.css';
import { filterDishes, reachCount, type Segment, segmentCounts, sortByUrgency } from './costing';
import { DishDetail } from './DishDetail';
import { DishRows } from './DishRows';

interface Loaded {
  /** The place these rows are for: a late answer of another place is never shown. */
  locationId: string;
  dishes: DishCost[];
  categories: MenuCategory[];
}

const SEGMENTS: readonly Segment[] = ['all', 'over', 'norecipe'];
const TABS = ['dishes', 'prices'] as const;

/** A media query as state; `window.matchMedia` is the one source. */
function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const q = window.matchMedia(query);
      q.addEventListener('change', cb);
      return () => {
        q.removeEventListener('change', cb);
      };
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/**
 * Costos (#1237, "Lista clara"): the screen's two sections as pill tabs, a one-line toolbar, a
 * strip with how many dishes reach their margin goal and a lean list, furthest below first. Tapping a
 * dish opens its detail beside the list on a laptop and over it on a phone. The numbers are the
 * API's (`GET /v1/costing/dishes`); this screen only orders and filters them.
 */
export function DishCosting({ admin }: { admin: AdminContextValue }) {
  const T = S.dishCosts;
  const [tab, setTab] = useState<(typeof TABS)[number]>('dishes');
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tab === 'dishes' ? 'prices' : 'dishes';
    setTab(next);
    tabs.current[next]?.focus();
  };
  return (
    <div className="costing">
      <div className="costing-head">
        <div
          role="tablist"
          aria-label={T.tabsLabel}
          className="finance-tabs finance-tabs-pill"
          onKeyDown={onTabKey}
        >
          {TABS.map((t) => (
            <button
              key={t}
              ref={(el) => {
                tabs.current[t] = el;
              }}
              type="button"
              role="tab"
              id={`costing-tab-${t}`}
              aria-selected={tab === t}
              aria-controls="costing-panel"
              tabIndex={tab === t ? 0 : -1}
              className="finance-tab"
              onClick={() => {
                setTab(t);
              }}
            >
              {T.tabs[t]}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id="costing-panel" aria-labelledby={`costing-tab-${tab}`}>
        {tab === 'dishes' ? (
          <Dishes admin={admin} />
        ) : (
          <>
            <p className="hint">{T.pricesSoon}</p>
            <p>{T.pricesWhat}</p>
          </>
        )}
      </div>
    </div>
  );
}

/** Dishes on one page of the list. */
const PAGE = 10;

function Dishes({ admin }: { admin: AdminContextValue }) {
  const { api, onExpired, locations } = admin;
  const T = S.dishCosts;
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  useShowBranch(locations.find((l) => l.id === locationId)?.name ?? null);
  const [text, setText] = useState('');
  const [page, setPage] = useState(0);
  const [categoryId, setCategoryId] = useState('');
  const [segment, setSegment] = useState<Segment>('all');
  const [open, setOpen] = useState<DishCost | null>(null);
  const phone = useMedia('(max-width: 719px)');
  const wide = useMedia('(min-width: 1024px)');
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
  const { data, failed, reload } = useServerData(fetchAll, locationId, onExpired, T.loadError);

  const shown = useMemo(
    () =>
      data === null ? [] : sortByUrgency(filterDishes(data.dishes, { text, categoryId, segment })),
    [data, text, categoryId, segment],
  );
  const counts = useMemo(() => segmentCounts(data?.dishes ?? []), [data]);
  const goals = useMemo(() => reachCount(data?.dishes ?? []), [data]);
  const categoryNames = useMemo(
    () => new Map((data?.categories ?? []).map((c) => [c.id, c.name])),
    [data],
  );

  // a new search, filter or branch starts at the first page
  const filters = `${locationId}|${categoryId}|${segment}|${text}`;
  useEffect(() => {
    setPage(0);
  }, [filters]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const at = Math.min(page, pages - 1);
  const onPage = shown.slice(at * PAGE, (at + 1) * PAGE);

  if (locationId === '') return <p className="hint">{T.noPlace}</p>;

  const close = () => {
    if (open !== null) setBack(open.menu_item_id);
    setOpen(null);
  };
  const detail =
    open === null ? null : (
      <DishDetail
        key={open.menu_item_id}
        admin={admin}
        locationId={locationId}
        dish={open}
        onBack={close}
        side={wide}
      />
    );
  // Full screen (phone, tablet): the detail replaces the list, as before.
  if (detail !== null && !wide) return detail;

  return (
    <div className="stack costing-body">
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
          {goals.total > 0 && (
            <p className="costing-strip">
              <span className="costing-strip-n">{T.reachN(goals.reach, goals.total)}</span>
              {T.reachWords(goals.total)}
            </p>
          )}
          <div className="costing-toolbar">
            <div className="field costing-search">
              <label htmlFor="costing-search" className="sr-only">
                {T.search}
              </label>
              <input
                id="costing-search"
                type="search"
                autoComplete="off"
                placeholder={T.search}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                }}
              />
            </div>
            <div className="costing-seg" role="group" aria-label={T.segmentsLabel}>
              {SEGMENTS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={segment === s}
                  data-segment={s}
                  onClick={() => {
                    setSegment(s);
                  }}
                >
                  {T.segments[s]}
                  <span className="costing-seg-n" data-over={s === 'over' && counts.over > 0}>
                    {counts[s]}
                  </span>
                </button>
              ))}
            </div>
            <div className="field finance-pill costing-cat-pick">
              <label htmlFor="costing-category" className="sr-only">
                {T.category}
              </label>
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
            {locations.length > 1 && (
              <div className="field finance-pill costing-place-pick">
                <label htmlFor="costing-place" className="sr-only">
                  {T.place}
                </label>
                <select
                  id="costing-place"
                  value={locationId}
                  onChange={(e) => {
                    setLocationId(e.target.value);
                    setCategoryId('');
                    setOpen(null);
                  }}
                >
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <p className="hint" aria-live="polite">
            {T.count(shown.length, data.dishes.length)}
          </p>
          {data.dishes.length === 0 ? (
            <p className="hint">{T.empty}</p>
          ) : shown.length === 0 ? (
            <p className="hint">{T.emptyFilter}</p>
          ) : (
            <div className={detail !== null ? 'costing-split costing-split-open' : 'costing-split'}>
              <DishRows
                rows={onPage}
                mode={phone ? 'cards' : 'table'}
                categoryNames={categoryNames}
                selectedId={open?.menu_item_id ?? null}
                onOpen={setOpen}
              />
              {detail !== null && <aside className="costing-side card">{detail}</aside>}
            </div>
          )}
          {pages > 1 && (
            <nav className="costing-pages" aria-label="Páginas de platillos">
              <span aria-live="polite">
                {at * PAGE + 1}–{Math.min((at + 1) * PAGE, shown.length)} de {shown.length}
              </span>
              <button
                type="button"
                className="btn btn-outline"
                disabled={at === 0}
                onClick={() => {
                  setPage(at - 1);
                }}
              >
                Anterior
              </button>
              <button
                type="button"
                className="btn btn-outline"
                disabled={at === pages - 1}
                onClick={() => {
                  setPage(at + 1);
                }}
              >
                Siguiente
              </button>
            </nav>
          )}
          {shown.length > 0 && <p className="hint">{T.explain}</p>}
        </>
      )}
    </div>
  );
}
