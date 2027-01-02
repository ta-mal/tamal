import type { SoldOutUntil } from '@tamal/api-client';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { refusals } from '../../../local/availability';
import {
  cutoffLabel,
  soldOutDishes,
  soldOutMeta,
  useMarkMenu,
  useSoldOutPlace,
} from '../../../local/kitchenMarks';
import { markDishes, untilOf } from '../../../local/markDishes';
import type { MenuEntry } from '../../../local/queries';
import { onServerClock } from '../../../local/serverClock';
import { agotadosAsk } from '../../../local/soldOutNotice';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { usePosContext } from '../PosContext';
import { PickSheet } from './PickSheet';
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
    const { marked, failed } = await markDishes(pos, session, items, available, until);
    if (failed) setError(S.pos.menu.mark.failed);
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
