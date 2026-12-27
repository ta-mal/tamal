import type { MenuEntry, MenuSection } from './queries';
import { businessDate } from './orderDocs';
import { soldOutDishes } from './kitchenMarks';
import { shownAvailable } from './soldOutDay';

/**
 * #1740 (proposed, recommended default "agotados-de-ayer", follow-up of #1728): the first time a
 * manager opens Mesas in a business day, one quiet notice says which dishes sold out "por hoy"
 * came back and which still are agotado ("Ayer se agotaron 3 platillos; hoy ya están a la venta.
 * 1 sigue agotado: Pozole."). The pull carries no memory of a mark that ended (the server reads
 * the dish for sale, `expireMarks` clears the mark), so the tablet remembers what was agotado at
 * its last reading of each business day, and compares at the first reading of the next.
 *
 * The business day is the corte's boundary (the location's cutoff in its time zone) on the
 * server's clock (`onServerClock`), never the tablet's midnight or clock: the caller passes `today`.
 * Pure functions; the hook and the notice are `modules/pos/floor/SoldOutNotice.tsx`.
 */

/** A dish that was agotado at the last reading of a business day. */
export interface Seen {
  id: string;
  name: string;
  /** "Hasta que lo quite" (or the back office's mark): it has no end of its own. */
  kept: boolean;
}

/** What the notice says: dishes back on sale, and dishes still agotado. */
export interface Notice {
  /** The business day it is for (the one it was worked out on). */
  day: string;
  /** The business day the dishes were agotado on, the last one this tablet read before `day`. */
  from: string;
  back: string[];
  still: string[];
  dismissed: boolean;
}

export interface NoticeState {
  /** The business day `seen` was last read on. */
  day: string;
  seen: Seen[];
  notice: Notice | null;
  /** The location it was read at: a tablet paired again starts over. */
  location?: string;
}

/** Where a business day is read: the location's zone and cutoff. */
export interface DayPlace {
  timeZone: string;
  cutoff: string;
  locationId?: string;
}

/** The business day (yyyy-mm-dd) of the server's instant `serverNowMs`. */
export function businessDayOf(serverNowMs: number, place: DayPlace): string {
  return businessDate(new Date(serverNowMs).toISOString(), place.timeZone, place.cutoff);
}

/** The day after a yyyy-mm-dd date. */
export function nextDay(day: string): string {
  const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * What stands after a reading of the menu on business day `today`.
 * - First reading: remember what is agotado, say nothing.
 * - Same day: remember what is agotado now (a dish put back by hand leaves the list, so it never
 *   counts as one that "came back"); the notice of the day, if any, stays.
 * - A later day: the "por hoy" dishes that were agotado and are for sale now came back; the
 *   dishes agotado "hasta que lo quite" from before today still are. Nothing back, no notice.
 * - An earlier day (a clock that went back): nothing changes.
 */
export function nextNotice(
  before: NoticeState | null,
  sections: readonly MenuSection[],
  today: string,
  place: DayPlace,
  serverNowMs = Number.NEGATIVE_INFINITY,
): NoticeState {
  // What was remembered at another location (a tablet paired again) is not this one's.
  const elsewhere =
    before?.location !== undefined &&
    place.locationId !== undefined &&
    before.location !== place.locationId;
  const prev = elsewhere ? null : before;
  const at = place.locationId === undefined ? {} : { location: place.locationId };
  const next = (state: NoticeState): NoticeState => ({ ...state, ...at });
  // A "por hoy" mark whose end has passed on the server's clock reads for sale at once, also in
  // the instant before the tablet's sync cycle clears it (`expireMarks`): the day and the dish
  // are read on one clock, or the day could roll over while the dish still seems agotado.
  const ended = (item: MenuEntry): boolean =>
    item.soldOut?.ends_at != null && shownAvailable(false, item.soldOut.ends_at, serverNowMs);
  const out = soldOutDishes(sections).filter((item) => !ended(item));
  const seen: Seen[] = out.map((item) => ({
    id: item.id,
    name: item.name,
    kept: item.soldOut?.ends_at == null,
  }));
  if (prev === null) {
    return next({ day: today, seen, notice: null });
  }
  if (today < prev.day) return prev;
  if (today === prev.day) return next({ ...prev, seen });

  const names = new Map(sections.flatMap((s) => s.items).map((item) => [item.id, item]));
  const back = prev.seen
    .filter((dish) => {
      const now = names.get(dish.id);
      return !dish.kept && now !== undefined && (now.available || ended(now));
    })
    .map((dish) => names.get(dish.id)?.name ?? dish.name);
  const still = out
    .filter((item) => {
      if (item.soldOut?.ends_at != null) return false;
      const since = item.soldOut?.since;
      if (since == null) return true;
      return businessDate(since, place.timeZone, place.cutoff) < today;
    })
    .map((item) => item.name);
  return next({
    day: today,
    seen,
    notice:
      back.length === 0 ? null : { day: today, from: prev.day, back, still, dismissed: false },
  });
}

/** The notice to show on business day `today`, or null (none, said already, or an old one). */
export function noticeToShow(state: NoticeState | null, today: string): Notice | null {
  const notice = state?.notice ?? null;
  return notice?.day === today && !notice.dismissed ? notice : null;
}

/** The state with its notice said (tapped or left). */
export function dismissed(state: NoticeState): NoticeState {
  return state.notice === null ? state : { ...state, notice: { ...state.notice, dismissed: true } };
}

/** One request to open Cocina's "Agotados" list, made on Mesas and taken when Cocina opens. */
let askedList = false;
export const agotadosAsk = {
  ask: (): void => {
    askedList = true;
  },
  take: (): boolean => {
    const was = askedList;
    askedList = false;
    return was;
  },
};

const KEY = 'tamal.soldout-notice';

/** What this tablet remembers (kept across app restarts; a bad or missing value reads as none). */
export function readNoticeState(): NoticeState | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return null;
    const value = JSON.parse(raw) as Partial<NoticeState>;
    return typeof value.day === 'string' && Array.isArray(value.seen)
      ? {
          day: value.day,
          seen: value.seen,
          notice: value.notice ?? null,
          ...(typeof value.location === 'string' ? { location: value.location } : {}),
        }
      : null;
  } catch {
    return null;
  }
}

export function saveNoticeState(state: NoticeState): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the notice is lost for today, nothing else.
  }
}
