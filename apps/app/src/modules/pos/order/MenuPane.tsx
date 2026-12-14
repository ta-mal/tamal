import type { MenuItem } from '@tamal/api-client';
import { memo, useDeferredValue, useMemo, useState } from 'react';
import type { Catalog } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { indexMenu, isAvailable, search } from './menu';
import { type GroupRule, needsChoice, rulesOf } from './modifiers';

interface MenuPaneProps {
  catalog: Catalog;
  /** How many of each dish are on the order and not sent yet, by dish id. */
  unsent: ReadonlyMap<string, number>;
  onTap: (item: MenuItem) => void;
}

/** What a dish's button says under its name: what must be chosen, or that there are options. */
function hintOf(rules: readonly GroupRule[]): string | null {
  if (rules.length === 0) return null;
  return needsChoice(rules)
    ? S.pos.menu.choose(rules.filter((rule) => rule.min > 0).map((rule) => rule.group.name))
    : S.pos.menu.optional;
}

interface ItemCardProps {
  item: MenuItem;
  hint: string | null;
  count: number;
  onTap: (item: MenuItem) => void;
}

/** One dish: its name, what it asks for, its price, and how many are on the order. */
const ItemCard = memo(function ItemCard({ item, hint, count, onTap }: ItemCardProps) {
  const available = isAvailable(item);
  return (
    <button
      type="button"
      className={available ? 'pos-item' : 'pos-item is-out'}
      data-item-id={item.id}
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
          <span className="pos-pill is-out">{S.pos.menu.soldOut}</span>
        </span>
      )}
      <span className="pos-item-price">{formatCentavos(item.price)}</span>
      {count > 0 && (
        <span className="pos-item-badge">
          <span aria-hidden="true">{count}</span>
          <span className="pos-sr">{S.pos.menu.unsentSpoken(count)}</span>
        </span>
      )}
    </button>
  );
});

/**
 * The menu: a search that forgives accents, the categories, and the dishes of the category
 * (or of the search) as buttons. The list follows the text a moment later
 * (`useDeferredValue`), so typing never waits for it.
 */
export function MenuPane({ catalog, unsent, onTap }: MenuPaneProps) {
  const [query, setQuery] = useState('');
  const [sectionId, setSectionId] = useState<string | null>(null);
  const deferredQuery = useDeferredValue(query);

  const sections = useMemo(
    () => catalog.sections.filter((section) => section.items.length > 0),
    [catalog],
  );
  const index = useMemo(() => indexMenu(sections.flatMap((section) => section.items)), [sections]);
  const hints = useMemo(
    () =>
      new Map(
        sections.flatMap((section) =>
          section.items.map((item) => [item.id, hintOf(rulesOf(item, catalog.groups))] as const),
        ),
      ),
    [sections, catalog.groups],
  );

  const searching = deferredQuery.trim() !== '';
  const current = sections.find((section) => section.id === sectionId) ?? sections[0];
  const shown = useMemo(
    () => (searching ? search(index, deferredQuery) : (current?.items ?? [])),
    [searching, index, deferredQuery, current],
  );

  return (
    <section className="pos-menu" aria-label={S.pos.menu.label}>
      <div className="pos-search">
        <Icon name="search" />
        <input
          type="search"
          value={query}
          placeholder={S.pos.menu.search}
          aria-label={S.pos.menu.searchLabel}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        {query !== '' && (
          <button
            type="button"
            className="pos-search-clear"
            onClick={() => {
              setQuery('');
            }}
          >
            <Icon name="close" />
            <span className="pos-sr">{S.pos.menu.clearSearch}</span>
          </button>
        )}
      </div>
      <p className="pos-sr" role="status">
        {searching ? S.pos.menu.results(shown.length) : ''}
      </p>

      {sections.length > 0 && (
        <div className="pos-cats" role="group" aria-label={S.pos.menu.categories}>
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className="pos-chip"
              aria-pressed={!searching && section.id === current?.id}
              onClick={() => {
                setSectionId(section.id);
                setQuery('');
              }}
            >
              {section.name} <small>{section.items.length}</small>
            </button>
          ))}
        </div>
      )}

      {shown.length === 0 ? (
        <div className="pos-empty">
          {searching ? (
            <>
              <b>{S.pos.menu.noResultsTitle(deferredQuery.trim())}</b>
              <span>{S.pos.menu.noResultsBody}</span>
            </>
          ) : (
            <>
              <b>{S.pos.menu.emptyTitle}</b>
              <span>{S.pos.menu.emptyBody}</span>
            </>
          )}
        </div>
      ) : (
        <ul className="pos-items">
          {shown.map((item) => (
            <li key={item.id}>
              <ItemCard
                item={item}
                hint={hints.get(item.id) ?? null}
                count={unsent.get(item.id) ?? 0}
                onTap={onTap}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
