import type { MenuItem } from '@tamal/api-client';
import {
  memo,
  type PointerEvent,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { markAvailability, refusals } from '../../../local/availability';
import type { Catalog } from '../../../local/queries';
import { onServerClock } from '../../../local/serverClock';
import { localDb } from '../../../local/store';
import type { PinKeys } from '../../../pin/pinCrypto';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { usePosContext } from '../PosContext';
import { emptySearchText, isAllergenQuery } from './dishInfo';
import { CategorySheet } from './CategorySheet';
import { DishInfoSheet } from './DishInfoSheet';
import { MarkSheet } from './MarkSheet';
import { cutMiddle, TILE_NAME_MAX } from './nameCut';
import { rankingOf, rememberRanking } from './rankingMemory';
import { useCatsFade } from './useCatsFade';
import {
  indexMenu,
  isAvailable,
  menuSections,
  offMenuItemOf,
  search,
  TOP_SELLERS_SHOWN,
  topSellerItems,
} from './menu';
import { type GroupRule, needsChoice, rulesOf } from './modifiers';

/** How long a finger rests on a dish before it counts as a long press. */
const HOLD_MS = 500;
/** How long after a mouse press ends a contextmenu event still counts as that mouse's (Windows sends it on release). */
const MOUSE_GRACE_MS = 150;
/** A finger that moves this far (px) is scrolling, not holding. */
const HOLD_SLOP = 10;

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
  /** #1930: "Agregar «…» fuera de menú" on an empty search, with the text typed. */
  onOffMenu: (typed: string) => void;
  /** #1323: the order this screen was entered with (null: a new one); its ranking is kept. */
  entryOrderId?: string | null | undefined;
  /** #1323: the order now (a new order has an id once its first dish is added). */
  orderId?: string | null | undefined;
  /**
   * #2049: open the category of this dish (a "Cambiar por otro" just voided it). Each new
   * `nonce` opens it once, and clears a search.
   */
  openAt?: { itemId: string; nonce: number } | null | undefined;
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
  /** #1544: the "i" in the card's corner: what the dish has and its allergens. */
  onInfo: (item: MenuItem) => void;
  /** A long press on the face (#1244): a manager marks the dish sold out, or back. Absent: none. */
  onHold?: ((item: MenuItem) => void) | undefined;
}

/**
 * Handlers for a press held for `HOLD_MS`: it calls `onHold` once, and the tap that ends it is
 * swallowed (`wasHeld`), so letting go does not also add the dish. A touch screen's own
 * context menu (a long press on Android) counts as the same hold.
 */
function useHold(onHold: (() => void) | undefined) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const pressing = useRef(false);
  /** The last press was a mouse's (until the next press, or the pointer leaves the card). */
  const mouse = useRef(false);
  const grace = useRef<number | null>(null);
  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  /** The press ended (or left the card): the mouse flag stays for a moment for a contextmenu that follows. */
  const letGo = () => {
    pressing.current = false;
    stop();
    if (grace.current !== null) window.clearTimeout(grace.current);
    grace.current = window.setTimeout(() => {
      mouse.current = false;
      grace.current = null;
    }, MOUSE_GRACE_MS);
  };
  if (onHold === undefined) return null;
  const fire = () => {
    stop();
    if (held.current) return;
    held.current = true;
    onHold();
  };
  return {
    onPointerDown: (event: PointerEvent) => {
      // TM-1346: a mouse press is never a long press (a mouse reaches "Marcar agotado" by the
      // card's "⋯"); a finger or a pen is.
      if (grace.current !== null) window.clearTimeout(grace.current);
      grace.current = null;
      mouse.current = event.pointerType === 'mouse';
      if (mouse.current) {
        held.current = false;
        return;
      }
      pressing.current = true;
      held.current = false;
      stop();
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(fire, HOLD_MS);
    },
    onPointerMove: (event: PointerEvent) => {
      const from = start.current;
      if (from === null) return;
      if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > HOLD_SLOP) stop();
    },
    onPointerUp: letGo,
    onPointerCancel: letGo,
    // #1348: a mouse released outside the card never reaches its pointerup: without this the
    // flag would stay set and the keyboard's context-menu key on this card would be ignored.
    onPointerLeave: letGo,
    onContextMenu: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      // A mouse's right click is a mouse press too: its contextmenu comes with the press (Mac,
      // Linux) or right after its release (Windows), inside the grace of `letGo`. Not the
      // event's `button`: a keyboard's context-menu key says 2 in some browsers (#1348).
      // Android's long press has no mouse press. Ctrl+click on a Mac follows a mouse press.
      if (mouse.current) return;
      // A right click with no press of ours going on is a new hold; one that follows our own
      // timer (Android's long press) is the same hold.
      if (!pressing.current) held.current = false;
      fire();
    },
    /** True once, right after a hold: the click that follows it is not a tap. */
    wasHeld: () => {
      const was = held.current;
      held.current = false;
      return was;
    },
  };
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
  onInfo,
  onHold,
}: ItemCardProps) {
  const available = isAvailable(item);
  const nameId = useId();
  const hold = useHold(
    onHold === undefined
      ? undefined
      : () => {
          onHold(item);
        },
  );
  return (
    <div className={available ? 'pos-tile' : 'pos-tile is-out'}>
      <button
        type="button"
        className={available ? 'pos-item' : 'pos-item is-out'}
        data-item-id={item.id}
        // Still a button: tapping a sold-out dish says why nothing was added.
        aria-disabled={!available}
        onPointerDown={hold?.onPointerDown}
        onPointerMove={hold?.onPointerMove}
        onPointerUp={hold?.onPointerUp}
        onPointerCancel={hold?.onPointerCancel}
        onPointerLeave={hold?.onPointerLeave}
        onContextMenu={hold?.onContextMenu}
        onClick={() => {
          if (hold?.wasHeld() === true) return;
          onTap(item);
        }}
      >
        {/* TM-2207: a phone's tile draws a name too long for two rows cut in the middle (CSS, from
            `data-cut`), so its end shows; the full name stays here for a screen reader. */}
        <b id={nameId} data-cut={cutMiddle(item.name, TILE_NAME_MAX) ?? undefined}>
          {item.name}
        </b>
        {available ? (
          hint !== null && (
            <span
              className={
                // "Con opciones" (nothing required): "+ Extras" says it, so a phone's tile may
                // drop it; "Elige ..." (a required choice) is the cue that a tap opens the sheet.
                hint === S.pos.menu.optional ? 'pos-item-hint is-optional' : 'pos-item-hint'
              }
            >
              {hint}
            </span>
          )
        ) : (
          <span className="pos-item-hint">
            <span className="pos-pill is-out">{S.pos.menu.soldOut}</span>
          </span>
        )}
        {/* TM-2207: the price and the count badge are one row (a phone draws it beside Nota). */}
        <span className="pos-item-foot">
          <span className="pos-item-price">{formatCentavos(item.price)}</span>
          {count > 0 && (
            <span className="pos-item-badge">
              <span aria-hidden="true">{count}</span>
              <span className="pos-sr">{S.pos.menu.unsentSpoken(count)}</span>
            </span>
          )}
        </span>
      </button>
      {/* #1544: a sibling of the face (a button cannot hold one), so the face's tap still adds. */}
      <button
        type="button"
        className="pos-tile-info"
        aria-label={S.pos.menu.info}
        aria-describedby={nameId}
        data-testid="dish-info-open"
        onClick={() => {
          onInfo(item);
        }}
      >
        <Icon name="info" />
      </button>
      {/* #1278: the way to mark a dish sold out, or back, is on the card (the long press stays). */}
      {!available && onHold !== undefined && (
        <div className="pos-tile-acts is-one">
          <button
            type="button"
            className="pos-tile-act"
            aria-describedby={nameId}
            onClick={() => {
              onHold(item);
            }}
          >
            {S.pos.menu.mark.back}
          </button>
        </div>
      )}
      {available && (
        <div
          className={`pos-tile-acts${hasExtras ? '' : ' is-one'}${onHold === undefined ? '' : ' has-more'}`}
        >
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
          {onHold !== undefined && (
            <button
              type="button"
              className="pos-tile-act is-more"
              aria-label={S.pos.menu.mark.out}
              aria-describedby={nameId}
              data-testid="mark-out"
              onClick={() => {
                onHold(item);
              }}
            >
              <Icon name="more" />
            </button>
          )}
        </div>
      )}
    </div>
  );
});

interface NoResultsProps {
  query: string;
  /** The catalog's active off-menu item, when it has one. */
  offMenu: MenuItem | undefined;
  onOffMenu: (typed: string) => void;
}

/**
 * #1930 (proposed, "platillo-libre"): under "Sin resultados", the way to ring a dish the menu
 * does not have: one tap on the button opens the sheet with what was typed as its name.
 */
export function NoResults({ query, offMenu, onOffMenu }: NoResultsProps) {
  const typed = query.trim();
  if (offMenu === undefined || typed === '') return null;
  return (
    <button
      type="button"
      className="btn btn-primary btn-pos pos-off-menu"
      data-testid="off-menu-open"
      onClick={() => {
        onOffMenu(typed);
      }}
    >
      {S.pos.menu.offMenuButton(typed)}
    </button>
  );
}

/**
 * The menu: a search that forgives accents, the categories, and the dishes of the category
 * (or of the search) as buttons. The list follows the text a moment later
 * (`useDeferredValue`), so typing never waits for it.
 */
export function MenuPane({
  catalog,
  unsent,
  onTap,
  onExtras,
  onNote,
  onOffMenu,
  entryOrderId = null,
  orderId = null,
  openAt = null,
}: MenuPaneProps) {
  const [query, setQuery] = useState('');
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState(0);
  const deferredQuery = useDeferredValue(query);
  // #1244: a long press on a dish asks a manager's PIN to mark it sold out, or back.
  const pos = usePosContext();
  const canMark = pos !== null;
  const [marking, setMarking] = useState<MenuItem | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  // #1544: the dish whose "i" was tapped. The card keeps it by id, so a sync while it is open
  // shows the dish as it is now.
  const [infoId, setInfoId] = useState<string | null>(null);
  const openInfo = useCallback((item: MenuItem) => {
    setInfoId(item.id);
  }, []);
  // What the server refused of a mark made here (even offline, minutes ago): read it.
  const refusal = useSyncExternalStore(refusals.subscribe, refusals.get);
  const confirmMark = useCallback(
    async (who: { id: string }, keys: PinKeys) => {
      const item = marking;
      if (pos === null || item === null) return;
      const back = !isAvailable(item);
      try {
        await markAvailability(await localDb(), {
          itemId: item.id,
          isAvailable: back,
          deviceId: pos.deviceId,
          authorizer: { staffId: who.id, keys },
          // The server's clock: it refuses a mark dated over 5 minutes ahead of it (#908).
          nowMs: onServerClock(Date.now()),
        });
      } catch {
        throw new Error(S.pos.menu.mark.failed);
      }
      setMarked(
        back ? S.pos.menu.mark.markedBack(item.name) : S.pos.menu.mark.markedOut(item.name),
      );
      setMarking(null);
    },
    [pos, marking],
  );

  // #1930: the off-menu item is no tile and no count; the empty search offers it.
  const sections = useMemo(() => menuSections(catalog.sections), [catalog]);
  const offMenu = useMemo(
    () => offMenuItemOf(catalog.sections.flatMap((section) => section.items)),
    [catalog],
  );
  if (openAt !== null && openAt.nonce !== openedAt) {
    setOpenedAt(openAt.nonce);
    const home = sections.find((section) =>
      section.items.some((each) => each.id === openAt.itemId),
    );
    if (home !== undefined) setSectionId(home.id);
    setQuery('');
  }
  const index = useMemo(
    () =>
      indexMenu(
        sections.flatMap((section) => section.items),
        catalog.groups,
      ),
    [sections, catalog.groups],
  );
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
  // #1323: coming back to the same order (the next round) keeps the ranking it was entered with.
  const [frozen, setFrozen] = useState(() => ({
    ranked: rankingOf(entryOrderId, Date.now()) ?? catalog.topSellers,
    withMenu: sections.length > 0,
  }));
  // A menu that was empty when this opened (the tablet's download not landed) takes the ranking
  // of the menu that arrives: nothing has moved under anyone's thumb yet.
  if (!frozen.withMenu && sections.length > 0) {
    setFrozen({
      ranked: rankingOf(entryOrderId, Date.now()) ?? catalog.topSellers,
      withMenu: true,
    });
  }
  const ranked = frozen.ranked;
  useEffect(() => {
    if (orderId !== null && frozen.withMenu) rememberRanking(orderId, frozen.ranked, Date.now());
  }, [orderId, frozen]);
  const top = useMemo(
    () =>
      topSellerItems(
        ranked,
        sections.flatMap((section) => section.items),
        TOP_SELLERS_SHOWN,
      ),
    [ranked, sections],
  );
  // TM-2248: a tab with nothing that can be sold is not shown (its count would read 0).
  const hasTop = top.some(isAvailable);
  const onTop = hasTop && (sectionId === null || sectionId === TOP_TAB);
  const current = onTop
    ? undefined
    : (sections.find((section) => section.id === sectionId) ?? sections[0]);
  const catsRow = useRef<HTMLDivElement>(null);
  const chosenTab = searching ? '' : onTop ? TOP_TAB : (current?.id ?? '');
  const allTabs = useMemo(
    () => [
      ...(top.length > 0 ? [{ id: TOP_TAB, name: S.pos.menu.topSellers, count: top.length }] : []),
      ...sections.map((section) => ({
        id: section.id,
        name: section.name,
        count: section.items.length,
      })),
    ],
    [top, sections],
  );
  // The tabs' text: a rename or a swap that keeps their number still re-measures the row.
  const tabsKey = useMemo(
    () => allTabs.map((tab) => `${tab.id}:${tab.name}:${String(tab.count)}`).join('|'),
    [allTabs],
  );
  const cats = useCatsFade(catsRow, chosenTab, tabsKey);
  const [catsSheet, setCatsSheet] = useState(false);
  const slideCats = (way: 1 | -1) => {
    const row = catsRow.current;
    row?.scrollBy({ left: way * Math.max(120, row.clientWidth * 0.7), behavior: 'smooth' });
  };
  const shown = useMemo(
    () => (searching ? search(index, deferredQuery) : onTop ? top : (current?.items ?? [])),
    [searching, index, deferredQuery, current, onTop, top],
  );
  // #1544: a search for an allergen says that only the dishes that mention it are shown.
  const allergenSearch = searching && isAllergenQuery(deferredQuery);
  const empty = emptySearchText(deferredQuery);
  const info =
    infoId === null
      ? undefined
      : sections.flatMap((section) => section.items).find((item) => item.id === infoId);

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
      <span className="pos-sr" role="status" data-testid="mark-notice">
        {marked ?? ''}
      </span>
      {refusal !== null && (
        <div className="pos-ticket-error" role="alert" data-testid="mark-refused">
          <span>{refusal}</span>
          <button
            type="button"
            className="pos-chip"
            onClick={() => {
              refusals.say(null);
            }}
          >
            {S.pos.menu.mark.refusedOk}
          </button>
        </div>
      )}

      {sections.length > 0 && (
        <div className="pos-cats-bar">
          {/* TM-2211: tabs cut at the left say so with a mirror arrow. */}
          {cats.before && (
            <button
              type="button"
              className="pos-cats-next pos-cats-prev"
              data-testid="cats-prev"
              aria-label={S.pos.menu.earlierCategories}
              onClick={() => {
                slideCats(-1);
              }}
            >
              <Icon name="back" />
            </button>
          )}
          <div ref={catsRow} className="pos-cats" role="group" aria-label={S.pos.menu.categories}>
            {hasTop && (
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
                {S.pos.menu.topSellers} <small>{top.filter(isAvailable).length}</small>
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
            {/* TM-2211: a row that scrolls ends with "Todas": a sheet of every category. */}
            {cats.scrolling && (
              <button
                type="button"
                className="pos-chip pos-cats-all"
                data-tab="all"
                data-testid="cats-all"
                onClick={() => {
                  setCatsSheet(true);
                }}
              >
                {S.pos.menu.allCategories}
              </button>
            )}
          </div>
          {/* #1284: tabs cut at the right say so with an arrow; one tap brings the next ones. */}
          {cats.more && (
            <button
              type="button"
              className="pos-cats-next"
              data-testid="cats-next"
              aria-label={S.pos.menu.moreCategories}
              onClick={() => {
                slideCats(1);
              }}
            >
              <Icon name="back" />
            </button>
          )}
          {catsSheet && (
            <CategorySheet
              tabs={allTabs}
              chosen={chosenTab}
              onPick={(id) => {
                setSectionId(id);
                setQuery('');
              }}
              onClose={() => {
                setCatsSheet(false);
              }}
            />
          )}
        </div>
      )}

      {shown.length === 0 ? (
        <div className="pos-empty">
          {searching ? (
            <>
              <b>{empty.title}</b>
              <span>{empty.body}</span>
              <NoResults query={deferredQuery} offMenu={offMenu} onOffMenu={onOffMenu} />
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
          {allergenSearch && (
            <li className="pos-items-note" data-testid="allergen-search-note">
              <Icon name="alert" />
              <span>{S.pos.dishInfo.onlyMention}</span>
            </li>
          )}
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
                onInfo={openInfo}
                onHold={canMark ? setMarking : undefined}
              />
            </li>
          ))}
        </ul>
      )}
      {info !== undefined && (
        <DishInfoSheet
          item={info}
          onAdd={onTap}
          onClose={() => {
            setInfoId(null);
          }}
        />
      )}
      {marking !== null && pos !== null && (
        <MarkSheet
          item={marking}
          available={isAvailable(marking)}
          authority={pos.authority}
          onConfirm={confirmMark}
          onClose={() => {
            setMarking(null);
          }}
        />
      )}
    </section>
  );
}
