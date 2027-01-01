import type { SoldOutUntil } from '@tamal/api-client';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { markAvailability, refusals } from '../../../local/availability';
import {
  cutoffLabel,
  dishesMatching,
  firstSectionFor,
  soldOutDishes,
  soldOutMeta,
  useMarkMenu,
  useSoldOutPlace,
} from '../../../local/kitchenMarks';
import type { MenuEntry } from '../../../local/queries';
import { onServerClock } from '../../../local/serverClock';
import { agotadosAsk } from '../../../local/soldOutNotice';
import { localDb } from '../../../local/store';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import { usePosContext } from '../PosContext';
import { KS } from './soldOutStrings';
import '../orderSheet.css';
import './kitchenSoldOut.css';

/** "Deshacer" stays this long after a mark, like the one after "Listo". */
const UNDO_MS = 5_000;

interface Done {
  /** #1877: one or several dishes marked in one go. */
  items: MenuEntry[];
  available: boolean;
  /** #1728: how long the sold-out mark lasts (or lasted, for a dish put back), for "Deshacer". */
  until: SoldOutUntil;
}

/** The toast after a mark: the dish's name, or how many (#1877). */
function doneText({ items, available }: Done): string {
  const [first] = items;
  if (items.length === 1 && first !== undefined) {
    return available
      ? S.pos.menu.mark.markedBack(first.name)
      : S.pos.menu.mark.markedOut(first.name);
  }
  return available ? KS.markedBackMany(items.length) : KS.markedOutMany(items.length);
}

/** How long a dish's mark lasts, as the list shows it: no end is "Hasta que lo quite". */
const untilOf = (item: MenuEntry): SoldOutUntil =>
  item.soldOut?.ends_at === null ? 'removed' : 'day_end';

/**
 * #1664 (proposed, recommended default "cocina-agota"): Cocina's "Agotar" and "Agotados" chips.
 * The person at the screen holds `pos.sold_out` (a cook, a manager) and marks with the PIN session
 * she typed her PIN in, so no manager's PIN: "Agotar", then the dish, is 2 taps; "Agotados", then
 * "Hay de nuevo", is 2 taps. The mark is the same fact as the menu card's (its own clock, the same
 * server rule), shown here at once and on every waiter's tablet at its next pull. Nothing shows
 * for a person without the permission, or with no PIN session (a test's context).
 *
 * #1728 (proposed, "agotado-por-hoy"): the sheet asks "¿Hasta cuándo?" with "Por hoy" chosen, so
 * the dish is still 2 taps; "Hasta que lo quite" is one more. Each "Agotados" row says who marked
 * it, when and for how long ("Toño · 21:04 · por hoy").
 */
export function KitchenSoldOut({ stationId }: { stationId: string }) {
  const pos = usePosContext();
  const menu = useMarkMenu();
  const place = useSoldOutPlace();
  // #1740: the notice on Mesas ("Ver agotados") opens Cocina with the list already open.
  const [open, setOpen] = useState<'pick' | 'list' | null>(() =>
    agotadosAsk.take() ? 'list' : null,
  );
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refusal = useSyncExternalStore(refusals.subscribe, refusals.get);
  useEffect(() => {
    if (done === null) return;
    const timer = window.setTimeout(() => {
      setDone(null);
    }, UNDO_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [done]);
  const out = useMemo(() => soldOutDishes(menu ?? []), [menu]);

  const session = pos?.pinSession;
  if (pos === null || session === undefined || !pos.permissions.includes('pos.sold_out')) {
    return null;
  }

  const cutoff = cutoffLabel(place?.cutoff ?? '05:00');

  /**
   * #1877: one sold-out fact per dish, each added by its own id (the same write as one mark), in
   * the order given. Returns the dishes marked; the first that fails stops the rest.
   */
  async function markAll(
    items: readonly MenuEntry[],
    available: boolean,
    until: SoldOutUntil = 'day_end',
  ): Promise<MenuEntry[]> {
    if (pos === null || session === undefined) return [];
    setError(null);
    const marked: MenuEntry[] = [];
    try {
      const db = await localDb();
      for (const item of items) {
        await markAvailability(db, {
          itemId: item.id,
          isAvailable: available,
          deviceId: pos.deviceId,
          session,
          until,
          // The server's clock, as the menu card's marks (never before the PIN: markAvailability).
          nowMs: onServerClock(Date.now()),
        });
        marked.push(item);
      }
    } catch {
      setError(S.pos.menu.mark.failed);
    }
    if (marked.length > 0) setDone({ items: marked, available, until });
    return marked;
  }

  async function mark(
    item: MenuEntry,
    available: boolean,
    until: SoldOutUntil = 'day_end',
  ): Promise<boolean> {
    return (await markAll([item], available, until)).length === 1;
  }

  return (
    <>
      <div className="cocina-sold-out" role="group" aria-label={KS.agotados}>
        <button
          type="button"
          className="cocina-station cocina-agotar-chip"
          aria-label={KS.agotarLabel}
          data-testid="cocina-agotar-chip"
          onClick={() => {
            setOpen('pick');
          }}
        >
          {KS.agotar}
        </button>
        {out.length > 0 && (
          <button
            type="button"
            className="cocina-station cocina-agotados-chip"
            aria-label={KS.agotadosLabel(out.length)}
            data-testid="cocina-agotados-chip"
            onClick={() => {
              setOpen('list');
            }}
          >
            {KS.agotados}
            <b className="cocina-agotados-count">{out.length}</b>
          </button>
        )}
      </div>
      {done !== null && (
        <p className="cocina-undo" role="status" data-testid="cocina-sold-out-done">
          <span>{doneText(done)}</span>
          <button
            type="button"
            className="cocina-undo-button"
            onClick={() => {
              const { items, available } = done;
              setDone(null);
              void markAll(items, !available, done.until).then((marked) => {
                if (marked.length > 0) setDone(null);
              });
            }}
          >
            {KS.undo}
          </button>
        </p>
      )}
      {(error ?? refusal) !== null && (
        <p className="notice notice-error cocina-sold-out-error" role="alert">
          <span>{error ?? refusal}</span>
          {error === null && (
            <button
              type="button"
              className="pos-chip"
              onClick={() => {
                refusals.say(null);
              }}
            >
              {S.pos.menu.mark.refusedOk}
            </button>
          )}
        </p>
      )}
      {open === 'pick' && (
        <PickSheet
          menu={menu}
          stationId={stationId}
          cutoff={cutoff}
          onConfirm={async (items, until) => {
            const marked = await markAll(items, false, until);
            if (marked.length === items.length) setOpen(null);
            return marked.map((item) => item.id);
          }}
          problem={error ?? refusal}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
      {open === 'list' && (
        <Sheet
          title={KS.listTitle}
          subtitle={KS.listSub(cutoff)}
          onClose={() => {
            setOpen(null);
          }}
        >
          <ul className="cocina-agotados" data-testid="cocina-agotados">
            {out.map((item) => (
              <li key={item.id} className="cocina-agotados-row">
                <span className="cocina-agotados-dish">
                  <span className="cocina-agotados-name">{item.name}</span>
                  {place !== null && (
                    <small className="cocina-agotados-meta" data-testid="cocina-agotados-meta">
                      {soldOutMeta(item, place, onServerClock(Date.now()), {
                        day: KS.metaDay,
                        kept: KS.metaKept,
                        join: KS.meta,
                      })}
                    </small>
                  )}
                </span>
                <button
                  type="button"
                  className="cocina-back"
                  aria-label={KS.backFor(item.name)}
                  onClick={() => {
                    void mark(item, true, untilOf(item)).then((ok) => {
                      if (ok && out.length === 1) setOpen(null);
                    });
                  }}
                >
                  {KS.back}
                </button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </>
  );
}

interface PickProps {
  menu: ReturnType<typeof useMarkMenu>;
  /** TM-2191: the station on screen; the sheet opens on its first category. */
  stationId: string;
  /** When "Por hoy" ends, as people read it ("5:00"). */
  cutoff: string;
  /** Marks the dishes (one fact each); answers the ids that were marked. */
  onConfirm: (items: readonly MenuEntry[], until: SoldOutUntil) => Promise<string[]>;
  onClose: () => void;
  /** A failure to say inside the sheet: the page's own notice sits under the modal layer. */
  problem: string | null;
}

const UNTIL: readonly { value: SoldOutUntil; label: string }[] = [
  { value: 'day_end', label: KS.untilDay },
  { value: 'removed', label: KS.untilKept },
];

/**
 * Today's menu: "¿Hasta cuándo?" ("Por hoy" chosen), then a category's dishes as big buttons, or
 * what a search finds across them (a dish's name, or an ingredient its description names).
 * #1877 (proposed, "agotar-varios"): a tap ticks a dish and the sheet stays open, so several can be
 * ticked (across searches and categories); one button, "Agotar 3 platillos", marks them all.
 */
function PickSheet({ menu, stationId, cutoff, onConfirm, onClose, problem }: PickProps) {
  const [query, setQuery] = useState('');
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [until, setUntil] = useState<SoldOutUntil>('day_end');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const sections = menu ?? [];
  const searching = query.trim() !== '';
  // TM-2191: until a category is tapped, the first one with a dish for the station on screen;
  // none has: today's first. A search still covers the whole menu.
  const home = firstSectionFor(sections, stationId);
  const section =
    sections.find((s) => s.id === sectionId) ?? sections.find((s) => s.id === home) ?? sections[0];
  const shown = searching ? dishesMatching(sections, query) : (section?.items ?? []);
  // Ticked dishes still for sale, in the menu's order (one just marked drops out by itself).
  const chosen = sections
    .flatMap((s) => s.items)
    .filter((item) => item.available && ticked.has(item.id));
  const pickable = shown.filter((item) => item.available);
  const allShownTicked = pickable.length > 0 && pickable.every((item) => ticked.has(item.id));
  const toggle = (ids: readonly string[], on: boolean) => {
    setTicked((before) => {
      const next = new Set(before);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  return (
    <Sheet
      title={KS.pickTitle}
      subtitle={KS.pickSub(cutoff)}
      // Not while the marks are being written: the batch would then close a later sheet.
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-pos btn-block"
          data-testid="cocina-agotar-confirm"
          disabled={chosen.length === 0 || busy}
          onClick={() => {
            setBusy(true);
            void onConfirm(chosen, until).finally(() => {
              setBusy(false);
            });
          }}
        >
          {chosen.length === 0 ? KS.agotarNone : KS.agotarN(chosen.length)}
        </button>
      }
    >
      <div className="cocina-pick" data-testid="cocina-agotar-sheet">
        {menu !== null && sections.length === 0 ? (
          <p className="hint">{KS.noMenu}</p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="cocina-until">
              <span className="pos-label" id="cocina-until">
                {KS.untilLabel}
              </span>
              <div className="pos-quick cocina-until">
                {UNTIL.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={until === option.value}
                    className="pos-chip"
                    onClick={() => {
                      setUntil(option.value);
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="pos-search">
              <Icon name="search" />
              <input
                type="search"
                value={query}
                placeholder={KS.search}
                aria-label={KS.searchLabel}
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
                  <span className="pos-sr">{KS.clearSearch}</span>
                </button>
              )}
            </div>
            {!searching && sections.length > 1 && (
              <div className="cocina-pick-cats" role="group" aria-label={KS.categories}>
                {sections.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="pos-chip"
                    aria-pressed={s.id === section?.id}
                    onClick={() => {
                      setSectionId(s.id);
                    }}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            )}
            {problem !== null && (
              <p className="notice notice-error" role="alert" data-testid="cocina-pick-problem">
                {problem}
              </p>
            )}
            {chosen.length > 0 && (
              <p className="cocina-pick-chosen" data-testid="cocina-pick-chosen">
                {KS.chosenNames(chosen.map((item) => item.name))}
              </p>
            )}
            {pickable.length > 1 && (
              <div className="cocina-pick-bar">
                <button
                  type="button"
                  className="pos-chip"
                  data-testid="cocina-pick-all"
                  onClick={() => {
                    toggle(
                      pickable.map((item) => item.id),
                      !allShownTicked,
                    );
                  }}
                >
                  {allShownTicked ? KS.pickNone(pickable.length) : KS.pickAll(pickable.length)}
                </button>
              </div>
            )}
            {searching && shown.length === 0 ? (
              <p className="hint">{KS.noMatch(query.trim())}</p>
            ) : (
              <ul className="cocina-pick-dishes">
                {shown.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="cocina-pick-dish"
                      disabled={!item.available}
                      aria-label={item.available ? KS.outFor(item.name) : undefined}
                      aria-pressed={item.available ? ticked.has(item.id) : undefined}
                      onClick={() => {
                        toggle([item.id], !ticked.has(item.id));
                      }}
                    >
                      <span>{item.name}</span>
                      {!item.available && <small>{KS.isOut}</small>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
