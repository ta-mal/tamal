import type { MenuItem } from '@tamal/api-client';
import { memo, useDeferredValue, useMemo, useState } from 'react';
import type { Menu } from '../../../local/index';
import { es, formatCentavos } from '../../../strings';
import { Button, IconButton } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { ToastSlot } from '../../../ui/ToastSlot';
import { byCategory, indexMenu, isAvailable, search } from './menu';
import { type GroupRule, needsChoice, rulesOf } from './modifiers';

interface MenuPaneProps {
  menu: Menu;
  /** The name of each station, by id: where a dish is made. */
  stations: ReadonlyMap<string, string>;
  /** How many of each dish are on the order and not sent yet, by dish id. */
  unsent: ReadonlyMap<string, number>;
  onTap: (item: MenuItem) => void;
}

/** What a dish's button says under its name: what must be chosen, or that there are options. */
function hintOf(rules: readonly GroupRule[]): string | null {
  if (rules.length === 0) return null;
  const required = rules.filter((rule) => rule.min > 0);
  return needsChoice(rules)
    ? es.pos.menu.choose(required.map((rule) => rule.group.name))
    : es.pos.menu.optional;
}

interface ItemCardProps {
  item: MenuItem;
  hint: string | null;
  station: string | null;
  count: number;
  onTap: (item: MenuItem) => void;
}

/** One dish: its name, what it asks for, its price, and how many are waiting on the order. */
const ItemCard = memo(function ItemCard({ item, hint, station, count, onTap }: ItemCardProps) {
  const available = isAvailable(item);
  return (
    <button
      type="button"
      className={available ? 'pos-item' : 'pos-item is-out'}
      // Still a button: tapping a sold-out dish says why nothing was added.
      aria-disabled={!available}
      onClick={() => {
        onTap(item);
      }}
    >
      <b>{item.name}</b>
      {available ? (
        hint !== null && <span className="pos-item-hint">{hint}</span>
      ) : (
        <span className="pos-item-hint">
          <span className="pill pill-danger">{es.pos.menu.soldOut}</span>
        </span>
      )}
      <span className="pos-item-foot">
        <span className="num">{formatCentavos(item.price)}</span>
        {station !== null && <span className="pos-item-station">{station}</span>}
      </span>
      {count > 0 && (
        <span className="pos-item-badge num">
          <span aria-hidden="true">{count}</span>
          <span className="sr-only">{es.pos.menu.unsentSpoken(count)}</span>
        </span>
      )}
    </button>
  );
});

/**
 * The menu: a search that forgives accents, the categories, and the dishes of the category
 * (or of the search) as buttons. Typing never waits for the list: the list follows the text
 * a moment later (`useDeferredValue`), and only the dishes whose number changed are redrawn.
 */
export function MenuPane({ menu, stations, unsent, onTap }: MenuPaneProps) {
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const deferredQuery = useDeferredValue(query);

  const categories = useMemo(() => byCategory(menu.categories, menu.items), [menu]);
  // Search answers in the menu's reading order: category by category. A dish whose category
  // was archived has no place in that order and goes last; search is how it is still found.
  const index = useMemo(() => {
    const placed = categories.flatMap(({ items }) => items);
    const known = new Set(placed);
    return indexMenu([...placed, ...menu.items.filter((item) => !known.has(item))]);
  }, [categories, menu.items]);
  const hints = useMemo(
    () => new Map(menu.items.map((item) => [item.id, hintOf(rulesOf(item, menu.modifierGroups))])),
    [menu],
  );

  const searching = deferredQuery.trim() !== '';
  // The first category until one is chosen; back to it if the chosen one was archived.
  const current = categories.find(({ category }) => category.id === categoryId) ?? categories[0];
  const shown = useMemo(
    () => (searching ? search(index, deferredQuery) : (current?.items ?? [])),
    [searching, index, deferredQuery, current],
  );

  return (
    <section className="pos-menu" aria-label={es.pos.menu.label}>
      <div className="pos-menu-tools">
        <div className="pos-search">
          <Icon name="search" />
          <input
            type="search"
            value={query}
            placeholder={es.pos.menu.search}
            aria-label={es.pos.menu.searchLabel}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
          {query !== '' && (
            <IconButton
              icon="x"
              label={es.pos.menu.clearSearch}
              onClick={() => {
                setQuery('');
              }}
            />
          )}
        </div>
        <p className="sr-only" role="status">
          {searching ? es.pos.menu.results(shown.length) : ''}
        </p>
      </div>

      {categories.length > 0 && (
        <div className="pos-cats" role="group" aria-label={es.pos.menu.categories}>
          {categories.map(({ category, items }) => (
            <button
              key={category.id}
              type="button"
              className="pos-cat"
              aria-pressed={!searching && category.id === current?.category.id}
              onClick={() => {
                setCategoryId(category.id);
                setQuery('');
              }}
            >
              <span>{category.name}</span>
              <small className="num">{items.length}</small>
            </button>
          ))}
        </div>
      )}

      {shown.length === 0 ? (
        <div className="pos-items-empty">
          {searching ? (
            <div className="pos-empty">
              <b>{es.pos.menu.noResultsTitle(deferredQuery.trim())}</b>
              <span>{es.pos.menu.noResultsBody}</span>
              <Button
                onClick={() => {
                  setQuery('');
                }}
              >
                {es.pos.menu.clearSearch}
              </Button>
            </div>
          ) : (
            <div className="pos-empty">
              <b>{es.pos.menu.emptyTitle}</b>
              <span>{es.pos.menu.emptyBody}</span>
            </div>
          )}
        </div>
      ) : (
        <ul className="pos-items">
          {shown.map((item) => (
            <li key={item.id}>
              <ItemCard
                item={item}
                hint={hints.get(item.id) ?? null}
                station={item.station_id == null ? null : (stations.get(item.station_id) ?? null)}
                count={unsent.get(item.id) ?? 0}
                onTap={onTap}
              />
            </li>
          ))}
        </ul>
      )}
      {/* Messages: at the foot of the dishes, clear of the bar under them and of the ticket. */}
      <ToastSlot />
    </section>
  );
}
