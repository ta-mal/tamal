import type { MenuItem } from '@tamal/api-client';
import { memo, useDeferredValue, useId, useMemo, useState } from 'react';
import type { Catalog } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { indexMenu, isAvailable, search, TOP_SELLERS_SHOWN, topSellerItems } from './menu';
import { type GroupRule, needsChoice, rulesOf } from './modifiers';

/** The id of the "Lo más pedido" tab among the categories' ids (they are uuids). */
const TOP_TAB = 'top';

interface MenuPaneProps {
  catalog: Catalog;
  /** How many of each dish are on the order and not sent yet, by dish id. */
  unsent: ReadonlyMap<string, number>;
  onTap: (item: MenuItem) => void;
  /** The tile's "+ Extras" button (design 08 section 5.2). */
  onExtras: (item: MenuItem) => void;
  /** The tile's "Nota" button. */
  onNote: (item: MenuItem) => void;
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
  /** The dish has a group that is not required: it gets "+ Extras" (design 08 section 5.2). */
  hasExtras: boolean;
  count: number;
  onTap: (item: MenuItem) => void;
  onExtras: (item: MenuItem) => void;
  onNote: (item: MenuItem) => void;
}

/**
 * One dish: its face (name, what it asks for, price, how many are on the order) and, under it,
 * the two 48 px buttons "+ Extras" (only when the dish has optional groups) and "Nota". A sold-out
 * dish has the face only.
 */
const ItemCard = memo(function ItemCard({
  item,
  hint,
  hasExtras,
  count,
  onTap,
  onExtras,
  onNote,
}: ItemCardProps) {
  const available = isAvailable(item);
  const nameId = useId();
  return (
    <div className={available ? 'pos-tile' : 'pos-tile is-out'}>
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
        <b id={nameId}>{item.name}</b>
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
      {available && (
        <div className={hasExtras ? 'pos-tile-acts' : 'pos-tile-acts is-one'}>
          {hasExtras && (
            <button
              type="button"
              className="pos-tile-act"
              aria-describedby={nameId}
              onClick={() => {
                onExtras(item);
              }}
            >
              {S.pos.item.extrasButton}
            </button>
          )}
          <button
            type="button"
            className="pos-tile-act"
            aria-describedby={nameId}
            onClick={() => {
              onNote(item);
            }}
          >
            {S.pos.item.noteButton}
          </button>
        </div>
      )}
    </div>
  );
});

/**
 * The menu: a search that forgives accents, the categories, and the dishes of the category
 * (or of the search) as buttons. The list follows the text a moment later
 * (`useDeferredValue`), so typing never waits for it.
 */
export function MenuPane({ catalog, unsent, onTap, onExtras, onNote }: MenuPaneProps) {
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

  // The dishes that have a group nobody must choose from: they get "+ Extras".
  const extras = useMemo(
    () =>
      new Set(
        sections.flatMap((section) =>
          section.items
            .filter((item) => rulesOf(item, catalog.groups).some((rule) => rule.min === 0))
            .map((item) => item.id),
        ),
      ),
    [sections, catalog.groups],
  );

  const searching = deferredQuery.trim() !== '';
  // "Lo más pedido" (#1243): the first tab and the one the menu opens on, when the device has
  // sales to rank. The ranking is read once when the menu opens: tiles never move under a
  // waiter's thumb because a sync landed. No sales yet: no tab, the first category is shown.
  const [frozen, setFrozen] = useState({
    ranked: catalog.topSellers,
    withMenu: sections.length > 0,
  });
  // A menu that was empty when this opened (the tablet's download not landed) takes the ranking
  // of the menu that arrives: nothing has moved under anyone's thumb yet.
  if (!frozen.withMenu && sections.length > 0) {
    setFrozen({ ranked: catalog.topSellers, withMenu: true });
  }
  const ranked = frozen.ranked;
  const top = useMemo(
    () =>
      topSellerItems(
        ranked,
        sections.flatMap((section) => section.items),
        TOP_SELLERS_SHOWN,
      ),
    [ranked, sections],
  );
  const onTop = top.length > 0 && (sectionId === null || sectionId === TOP_TAB);
  const current = onTop
    ? undefined
    : (sections.find((section) => section.id === sectionId) ?? sections[0]);
  const shown = useMemo(
    () => (searching ? search(index, deferredQuery) : onTop ? top : (current?.items ?? [])),
    [searching, index, deferredQuery, current, onTop, top],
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
          {top.length > 0 && (
            <button
              type="button"
              className="pos-chip"
              data-tab="top"
              aria-pressed={!searching && onTop}
              onClick={() => {
                setSectionId(TOP_TAB);
                setQuery('');
              }}
            >
              {S.pos.menu.topSellers} <small>{top.length}</small>
            </button>
          )}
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
                hasExtras={extras.has(item.id)}
                count={unsent.get(item.id) ?? 0}
                onTap={onTap}
                onExtras={onExtras}
                onNote={onNote}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
