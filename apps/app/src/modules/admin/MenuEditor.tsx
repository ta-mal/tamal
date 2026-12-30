import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  type ApiClient,
  isApiError,
  type Location,
  type MenuCategory,
  type MenuItem,
  type ModifierGroup,
  type Station,
} from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { useAdmin } from './AdminContext';
import { DishPanel } from './DishPanel';
import './menu.css';
import { availabilityBody, formatCents } from './menuForm';
import { findDishes, menuSections } from './menuList';
import { readStaffNames } from './soldOutPeople';
import { isSoldOut, soldOutCount, soldOutLine, soldOutOnly } from './soldOutView';

/** The panel open over the menu: a new dish (or one that starts as a copy), or one of the list. */
type Open = { item: null; source: MenuItem | null } | { item: MenuItem; source: null };
type Load = { k: 'loading' } | { k: 'error'; message: string } | { k: 'ready'; items: MenuItem[] };

const RELOAD_MS = 5000;

const upsert = (items: readonly MenuItem[], dish: MenuItem): MenuItem[] =>
  items.some((i) => i.id === dish.id)
    ? items.map((i) => (i.id === dish.id ? dish : i))
    : [...items, dish];

/**
 * The menu's dishes (#158) as a printed menu: categories with their dishes and prices. A dish
 * opens in a panel over the page, and the page stays where it was.
 */
export function MenuEditor({ api, onExpired }: { api: ApiClient; onExpired: () => void }) {
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [groups, setGroups] = useState<ModifierGroup[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [load, setLoad] = useState<Load>({ k: 'loading' });
  const [typed, setTyped] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  const [attempt, setAttempt] = useState(0);
  // #1967: "Agotados (N)": the count is over the whole menu, whatever the search or category says.
  const [onlyOut, setOnlyOut] = useState(false);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [backing, setBacking] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  // An account limited to some locations may be refused a dish for every location (403): the
  // form then makes the dish for its one location, or asks which of several (TM-743, TM-765).
  const admin = useAdmin();
  const limited = admin !== null && !admin.allLocations;

  useEffect(() => {
    const run = { stopped: false };
    let again: number | undefined;
    void (async () => {
      try {
        const [cats, found, places, kitchens, items, staffNames] = await Promise.all([
          api.listAll('listMenuCategories'),
          api.listAll('listModifierGroups'),
          api.listAll('listLocations'),
          api.listAll('listStations'),
          api.listAll('listMenuItems'),
          readStaffNames(api),
        ]);
        if (run.stopped) return;
        setNames(staffNames);
        // Archived ones stay: a dish still in one shows its name and keeps it in its form.
        setCategories(cats);
        setGroups(found.filter((g) => g.is_active !== false));
        setLocations(places);
        setStations(kitchens.filter((s) => s.is_active !== false));
        setLoad({ k: 'ready', items });
      } catch (error) {
        if (run.stopped) return;
        // The sign-in ended: back to the sign-in screen, as the other admin screens do.
        if (isApiError(error) && error.status === 401) onExpired();
        const message =
          isApiError(error) && !error.unreachable ? error.messageEs : S.menu.loadError;
        // A reload that fails keeps the menu on screen, with what was just saved in it.
        setLoad((l) => (l.k === 'ready' ? l : { k: 'error', message }));
        // It may be old (a save whose answer was lost): it tries until it is the server's.
        if (attempt > 0) {
          again = window.setTimeout(() => {
            setAttempt((n) => n + 1);
          }, RELOAD_MS);
        }
      }
    })();
    return () => {
      run.stopped = true;
      window.clearTimeout(again);
    };
  }, [api, onExpired, attempt]);

  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  // The list reloads after every change; until it does, the rows show what was just done (#782).
  const show = (change: (items: MenuItem[]) => MenuItem[]) => {
    setLoad((l) => (l.k === 'ready' ? { k: 'ready', items: change(l.items) } : l));
  };

  // "Volver a disponible": one tap, no form, with one location. With several, a dish is out per
  // location and this list does not say which: the dish's panel opens, where "Agotado" asks
  // which location (#1967; the per-location list is a follow-up).
  async function backOnSale(item: MenuItem) {
    if (backing) return;
    if (locations.length > 1) {
      setOpen({ item, source: null });
      return;
    }
    setBacking(true);
    try {
      const saved = await api.call('updateMenuItem', {
        path: { id: item.id },
        body: availabilityBody(item, true, locations[0]?.id ?? null),
      });
      show((items) => upsert(items, saved));
      toast.success(S.menu.backOnSaleDone(item.name));
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      toast.error(isApiError(error) && !error.unreachable ? error.messageEs : S.menu.saveError);
    } finally {
      setBacking(false);
      reload();
      // The row is gone: the keyboard goes to the chip, not to the page's start.
      chipRef.current?.focus({ preventScroll: true });
    }
  }

  // The panel gives the focus back to what opened it. If that went away (an archived dish) it
  // falls to the page's start: it goes to the dish's row, else to "Nuevo platillo".
  const newButton = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  const openId = open === null ? null : (open.item?.id ?? '');
  useEffect(() => {
    const closed = last.current;
    last.current = openId;
    if (openId !== null || closed === null || document.activeElement !== document.body) return;
    const rows = sheet.current?.querySelectorAll<HTMLElement>('[data-dish]') ?? [];
    const row = [...rows].find((r) => r.dataset.dish === closed);
    (row ?? newButton.current)?.focus({ preventScroll: true });
  }, [openId]);

  const menu = load.k === 'ready' ? load.items : [];
  const found = findDishes(onlyOut ? soldOutOnly(menu) : menu, typed).filter(
    (d) => categoryId === '' || d.category_id === categoryId,
  );
  const zone = locations[0]?.timezone ?? 'America/Mexico_City';
  const categoryName = (c: MenuCategory) =>
    c.is_active === false ? S.menu.categoryArchived(c.name) : c.name;
  return (
    <div className="carta-page" ref={sheet}>
      <div className="carta-tools">
        <div className="field">
          <label htmlFor="menu-search">{S.menu.search}</label>
          <input
            id="menu-search"
            type="search"
            autoComplete="off"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="menu-category-filter">{S.menu.categoryFilter}</label>
          <select
            id="menu-category-filter"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
            }}
          >
            <option value="">{S.menu.allCategories}</option>
            {categories
              .filter((c) => c.is_active !== false || c.id === categoryId)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {categoryName(c)}
                </option>
              ))}
          </select>
        </div>
        {load.k === 'ready' && (
          <button
            type="button"
            ref={chipRef}
            className="carta-out-chip"
            aria-pressed={onlyOut}
            onClick={() => {
              setOnlyOut((on) => !on);
            }}
          >
            {S.menu.soldOutChip(soldOutCount(menu))}
          </button>
        )}
        <button
          type="button"
          ref={newButton}
          className="btn btn-primary"
          disabled={load.k !== 'ready'}
          onClick={() => {
            setOpen({ item: null, source: null });
          }}
        >
          ＋ {S.menu.newItem}
        </button>
      </div>
      {load.k === 'loading' && (
        <p aria-busy="true">
          <Spinner /> {S.menu.loading}
        </p>
      )}
      {load.k === 'error' && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {load.message}
          </p>
          <button type="button" className="btn btn-outline btn-pos" onClick={reload}>
            {S.menu.retry}
          </button>
        </div>
      )}
      {load.k === 'ready' && found.length === 0 && (
        <p className="hint">
          {typed.trim() === '' && categoryId === ''
            ? onlyOut
              ? S.menu.soldOutNone
              : S.menu.empty
            : S.menu.emptySearch}
        </p>
      )}
      {found.length > 0 && (
        <div className="carta" role="group" aria-label={S.menu.listLabel}>
          {menuSections(found, categories).map(({ id, category, dishes }) => (
            <section key={id} aria-labelledby={`carta-${id}`}>
              <h3 id={`carta-${id}`}>
                {category === null ? S.menu.noCategory : categoryName(category)}
              </h3>
              <ul>
                {dishes.map((dish) => (
                  <li key={dish.id}>
                    <button
                      type="button"
                      className="carta-dish"
                      data-dish={dish.id}
                      aria-haspopup="dialog"
                      onClick={() => {
                        setOpen({ item: dish, source: null });
                      }}
                    >
                      <span className="carta-name" data-out={isSoldOut(dish)}>
                        {dish.name}
                      </span>{' '}
                      <span className="carta-dots" aria-hidden="true" />
                      {isSoldOut(dish) && <em>{S.menu.soldOut}</em>}{' '}
                      <span className="carta-price">{formatCents(dish.price)}</span>
                    </button>
                    {onlyOut && (
                      <div className="carta-out">
                        <span data-testid="menu-out-who">
                          {soldOutLine(dish, names, zone, Date.now())}
                        </span>
                        <button
                          type="button"
                          className="btn btn-outline"
                          aria-label={S.menu.backAvailableFor(dish.name)}
                          disabled={backing}
                          onClick={() => {
                            void backOnSale(dish);
                          }}
                        >
                          {S.menu.backAvailable}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {open !== null && (
        <DishPanel
          key={open.item?.id ?? `new-${open.source?.id ?? ''}`}
          api={api}
          item={open.item}
          source={open.source}
          menu={menu}
          categories={categories}
          groups={groups}
          locations={locations}
          limited={limited}
          stations={stations}
          onDone={(message, listed) => {
            setOpen(null);
            toast.success(message);
            if (listed !== undefined) {
              show((items) =>
                'removed' in listed
                  ? items.filter((i) => i.id !== listed.removed)
                  : upsert(items, listed),
              );
            }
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
            // its answer may have been lost, and the list read again with it
            setCategories((all) => (all.some((c) => c.id === made.id) ? all : [...all, made]));
          }}
        />
      )}
    </div>
  );
}
