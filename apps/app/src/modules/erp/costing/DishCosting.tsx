import { useShowBranch } from '../../../shell/branch';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import {
  type DishCost,
  type MenuCategory,
  type MenuItem,
  type PaletteColor,
  roleHasPermission,
} from '@tamal/api-client';
import { S } from '../../../strings';
import { Spinner } from '../../../ui/Shell';
import { SlideTabs } from '../../../ui/SlideTabs';
import type { AdminContextValue } from '../../admin/AdminContext';
import { DishPanel } from '../../admin/DishPanel';
import { useServerData } from '../../admin/kit';
import { type MenuData, readMenu } from '../../admin/menuList';
import '../../admin/menu.css';
import { accessOf } from '../inventory/kit';
import './costing.css';
import {
  filterDishes,
  type Segment,
  segmentCounts,
  sortByProfit,
  type WithRecipe,
} from './costing';
import { DishDetail } from './DishDetail';
import { DishRows } from './DishRows';

interface Loaded {
  /** The place these rows are for: a late answer of another place is never shown. */
  locationId: string;
  dishes: DishCost[];
  categories: MenuCategory[];
  /** What the dish's panel needs; null when the account cannot change a dish. */
  menu: MenuData | null;
  recipes: WithRecipe;
  /** The colour of the cost, as CSS. */
  color: string;
}

const SEGMENTS: readonly Segment[] = ['all', 'norecipe'];
const TABS = ['dishes', 'prices'] as const;
const STARTER_COLOR: PaletteColor = 'naranja';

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
 * Costos (#2064): what each dish costs and leaves, in pesos and as parts of its price without IVA,
 * what leaves the most first. Tapping a dish opens where its cost comes from in a panel. The
 * numbers are the API's (`GET /v1/costing/dishes`); this screen only orders and filters them.
 */
export function DishCosting({
  admin,
  section,
  onSection,
}: {
  admin: AdminContextValue;
  /** The tab to open on, and where the choice is told: "Volver" comes back to it. */
  section: string | undefined;
  onSection: ((id: string) => void) | undefined;
}) {
  const T = S.dishCosts;
  const [tab, setTab] = useState(TABS.find((t) => t === section) ?? 'dishes');
  return (
    <div className="costing">
      <SlideTabs
        look="line"
        label={T.tabsLabel}
        options={TABS.map((value) => ({ value, label: T.tabs[value] }))}
        value={tab}
        onChange={(t) => {
          setTab(t);
          onSection?.(t);
        }}
      >
        {tab === 'dishes' ? (
          <Dishes admin={admin} />
        ) : (
          <>
            <p className="hint">{T.pricesSoon}</p>
            <p>{T.pricesWhat}</p>
          </>
        )}
      </SlideTabs>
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
  const [open, setOpen] = useState<
    { dish: DishCost } | { item: MenuItem; source: null } | { item: null; source: MenuItem } | null
  >(null);
  const canEdit = roleHasPermission(admin.role, 'catalog.write');
  const phone = useMedia('(max-width: 719px)');

  const fetchAll = useCallback(async (): Promise<Loaded> => {
    const [dishes, categories, recipes, color, menu] = await Promise.all([
      api.listAll('listDishCosts', { query: { location_id: locationId } }),
      // The filter is a help: the list still works if the categories can't be read.
      api.listAll('listMenuCategories').catch((): MenuCategory[] => []),
      api.listAll('listRecipes', { query: { target_kind: 'menu_item' } }),
      api.call('getSettings').then(
        (settings) => settings.chart_colors.dish_cost,
        () => STARTER_COLOR,
      ),
      canEdit ? readMenu(api) : null,
    ]);
    return {
      dishes,
      categories,
      menu,
      recipes: new Set(recipes.map((r) => r.target_id)),
      color: `var(--palette-${color})`,
      locationId,
    };
  }, [api, locationId, canEdit]);
  const { data, failed, reload, change } = useServerData(
    fetchAll,
    locationId,
    onExpired,
    T.loadError,
  );

  const shown = useMemo(
    () =>
      data === null
        ? []
        : sortByProfit(filterDishes(data.dishes, data.recipes, { text, categoryId, segment })),
    [data, text, categoryId, segment],
  );
  const counts = useMemo(
    () => segmentCounts(data?.dishes ?? [], data?.recipes ?? new Set()),
    [data],
  );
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
            <SlideTabs
              label={T.segmentsLabel}
              options={SEGMENTS.map((value) => ({
                value,
                label: `${T.segments[value]} (${String(counts[value])})`,
              }))}
              value={segment}
              onChange={setSegment}
            />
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
            <DishRows
              rows={onPage}
              phone={phone}
              recipes={data.recipes}
              color={data.color}
              categoryNames={categoryNames}
              onOpen={(dish) => {
                // one that is not in the menu can only be looked at
                const item = data.menu?.items.find((i) => i.id === dish.menu_item_id);
                setOpen(item === undefined ? { dish } : { item, source: null });
              }}
            />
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
        </>
      )}
      {/* outside: a list that cannot be read again does not take away what is being typed */}
      {open !== null && data !== null && 'dish' in open && (
        <DishDetail
          admin={admin}
          locationId={locationId}
          dish={open.dish}
          hasRecipe={data.recipes.has(open.dish.menu_item_id)}
          color={data.color}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
      {open !== null && data?.menu != null && 'item' in open && (
        <DishPanel
          key={open.item?.id ?? `new-${open.source?.id ?? ''}`}
          api={api}
          access={accessOf(admin)}
          first={open.item === null ? 'info' : 'recipe'}
          at={locationId}
          item={open.item}
          source={open.source}
          menu={data.menu.items}
          categories={data.menu.categories}
          groups={data.menu.groups}
          locations={data.menu.locations}
          limited={!admin.allLocations}
          stations={data.menu.stations}
          onDone={(message) => {
            setOpen(null);
            toast.success(message);
            reload();
          }}
          onClose={() => {
            setOpen(null);
          }}
          onDuplicate={(source) => {
            setOpen({ item: null, source });
          }}
          onChanged={reload}
          onCategory={(made) => {
            change((d) =>
              d.menu === null || d.menu.categories.some((c) => c.id === made.id)
                ? d
                : { ...d, menu: { ...d.menu, categories: [...d.menu.categories, made] } },
            );
          }}
        />
      )}
    </div>
  );
}
