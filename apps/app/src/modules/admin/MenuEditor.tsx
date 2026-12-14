import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { ItemForm } from './ItemForm';
import { formatCents } from './menuForm';

/** `n` numbers each opening of a form: it is the form's React key and what a late answer must match. */
type Mode = { k: 'none' } | { k: 'new'; n: number } | { k: 'edit'; item: MenuItem; n: number };
type Load = { k: 'loading' } | { k: 'error'; message: string } | { k: 'ready'; items: MenuItem[] };

const SEARCH_WAIT_MS = 250;

/** Which form is open: a dish's id, or 'new'. */
const modeKey = (m: Mode) => (m.k === 'edit' ? m.item.id : m.k === 'new' ? 'new' : '');

/**
 * The menu's dishes (#158): a list with search and a category filter, a form to create one
 * with only a name, a category and a price, and the same form to edit, duplicate or archive.
 * On a phone the form takes the place of the list; from a tablet up they sit side by side.
 */
export function MenuEditor({ api, onExpired }: { api: ApiClient; onExpired: () => void }) {
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [groups, setGroups] = useState<ModifierGroup[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [load, setLoad] = useState<Load>({ k: 'loading' });
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [mode, setMode] = useState<Mode>({ k: 'none' });
  // Goes up whenever a form is opened, so a form of the same dish (or a second "new") opened
  // again is another form to a late answer (#786).
  const opened = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // An account limited to some locations may be refused a dish for every location (403): the
  // form then makes the dish for its one location, or asks which of several (TM-743, TM-765).
  const admin = useAdmin();
  const limited = admin !== null && !admin.allLocations;

  useEffect(() => {
    const wait = setTimeout(() => {
      setQ(typed.trim());
    }, SEARCH_WAIT_MS);
    return () => {
      clearTimeout(wait);
    };
  }, [typed]);

  useEffect(() => {
    const run = { stopped: false };
    void (async () => {
      try {
        const [cats, found, places, kitchens, items] = await Promise.all([
          api.listAll('listMenuCategories'),
          api.listAll('listModifierGroups'),
          api.listAll('listLocations'),
          api.listAll('listStations'),
          api.listAll('listMenuItems', {
            query: {
              ...(q === '' ? {} : { q }),
              ...(categoryId === '' ? {} : { category_id: categoryId }),
            },
          }),
        ]);
        if (run.stopped) return;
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
        setLoad({
          k: 'error',
          message: isApiError(error) && !error.unreachable ? error.messageEs : S.menu.loadError,
        });
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, onExpired, q, categoryId, attempt]);

  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  const names = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  // Opens the form of a dish, or a new one; the dish already open keeps its form and its typing.
  function openForm(next: { k: 'new' } | { k: 'edit'; item: MenuItem }) {
    setNotice(null);
    if (modeKey({ ...next, n: 0 }) === modeKey(mode)) return;
    opened.current += 1;
    setMode({ ...next, n: opened.current });
  }

  // A form's answer may arrive after the user opened another dish (the list stays usable beside
  // the form on a wide screen): it changes what is open only if its own form is still the open
  // one, by its opening number, not by its dish (#783, #786). The notice, the listed row and the
  // reload apply either way.
  function done(
    formN: number,
    message: string,
    open?: MenuItem,
    listed?: MenuItem | { removed: string },
  ) {
    setNotice(message);
    if (listed !== undefined) {
      // The list reloads below; until it does, the rows must show what was just done: a row
      // opened now shows what was saved, a new or copied dish is there, an archived one is gone.
      setLoad((l) => {
        if (l.k !== 'ready') return l;
        if ('removed' in listed) {
          return { k: 'ready', items: l.items.filter((i) => i.id !== listed.removed) };
        }
        if (l.items.some((i) => i.id === listed.id)) {
          return { k: 'ready', items: l.items.map((i) => (i.id === listed.id ? listed : i)) };
        }
        // A new dish joins only a list it belongs to; the reload settles the rest.
        const fits =
          (categoryId === '' || categoryId === listed.category_id) &&
          listed.name.toLowerCase().includes(q.toLowerCase());
        return fits ? { k: 'ready', items: [...l.items, listed] } : l;
      });
    }
    opened.current += 1;
    const reopened: Mode =
      open === undefined ? { k: 'none' } : { k: 'edit', item: open, n: opened.current };
    // An archived dish's form closes whichever opening it is: a reopened form of it would
    // otherwise stay editable though the dish left the list (#806).
    const archivedId = listed !== undefined && 'removed' in listed ? listed.removed : null;
    setMode((current) => {
      if (current.k === 'none') return current;
      if (current.k === 'edit' && current.item.id === archivedId) return { k: 'none' };
      return current.n !== formN ? current : reopened;
    });
    reload();
  }

  // When a form closes, focus goes back to the list: the row of the dish that was open if it is
  // still listed, else the "Nuevo platillo" button. Without it focus falls to the page's start.
  const newButton = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const wasOpen = useRef<string | null>(null);
  const key = modeKey(mode);
  useEffect(() => {
    const closed = wasOpen.current;
    wasOpen.current = key === '' ? null : key;
    if (key !== '' || closed === null) return;
    // Focus that moved elsewhere (the search box) while the answer was on its way stays there;
    // after the form's own button went away it is on the page body.
    if (document.activeElement !== document.body) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-dish]');
    const row = Array.from(rows ?? []).find((r) => r.dataset.dish === closed);
    (row ?? newButton.current)?.focus();
  }, [key]);

  const editing = mode.k !== 'none';
  const items = load.k === 'ready' ? load.items : [];
  return (
    <div className="menu-editor" data-editing={editing}>
      <div className="menu-list-side">
        <div className="menu-toolbar">
          <div className="field menu-search">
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
                    {c.is_active === false ? S.menu.categoryArchived(c.name) : c.name}
                  </option>
                ))}
            </select>
          </div>
          <button
            type="button"
            ref={newButton}
            className="btn btn-primary btn-pos"
            onClick={() => {
              openForm({ k: 'new' });
            }}
          >
            ＋ {S.menu.newItem}
          </button>
        </div>
        {notice !== null && (
          <p className="notice notice-ok" role="status">
            {notice}
          </p>
        )}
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
        {load.k === 'ready' && items.length === 0 && (
          <p className="hint">
            {q === '' && categoryId === '' ? S.menu.empty : S.menu.emptySearch}
          </p>
        )}
        {items.length > 0 && (
          <ul className="menu-list" aria-label={S.menu.listLabel} ref={listRef}>
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="menu-row"
                  data-dish={item.id}
                  aria-pressed={mode.k === 'edit' && mode.item.id === item.id}
                  onClick={() => {
                    openForm({ k: 'edit', item });
                  }}
                >
                  <span className="menu-row-what">
                    <span className="menu-row-name">{item.name}</span>
                    <span className="menu-row-meta">
                      {names.get(item.category_id) ?? ''}
                      {item.is_available === false && (
                        <span className="chip chip-warn">{S.menu.soldOut}</span>
                      )}
                    </span>
                  </span>
                  <span className="menu-row-price">{formatCents(item.price)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {mode.k !== 'none' && (
        <div className="menu-form-side">
          <ItemForm
            key={mode.n}
            api={api}
            item={mode.k === 'edit' ? mode.item : null}
            categories={categories}
            groups={groups}
            locations={locations}
            limited={limited}
            stations={stations}
            onDone={(message, open, saved) => {
              done(mode.n, message, open, saved);
            }}
            onCancel={() => {
              setMode({ k: 'none' });
            }}
            onChanged={(message) => {
              setNotice(message);
              reload();
            }}
            onCategory={(made) => {
              setCategories((all) => [...all, made]);
            }}
          />
        </div>
      )}
    </div>
  );
}
