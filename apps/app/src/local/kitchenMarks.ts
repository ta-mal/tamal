import { useEffect, useState, useSyncExternalStore } from 'react';
import type { LocalDb } from '../db/types';
import { wordsOf } from '../modules/pos/order/dishInfo';
import { markWrites } from './availability';
import { type MenuEntry, type MenuSection, readMenu } from './queries';
import { localDb, useSyncState } from './store';
import { readDayRule } from './storedLocation';

/**
 * #1664 (proposed, recommended default "cocina-agota"): what Cocina's "Agotar" and "Agotados"
 * read: today's menu on this tablet, as the waiters' tablets show it. Never the network.
 */

/** The dishes sold out now, in the menu's order. */
export function soldOutDishes(sections: readonly MenuSection[]): MenuEntry[] {
  return sections.flatMap((section) => section.items.filter((item) => !item.available));
}

/**
 * TM-2289: the dishes an alert names (by id) that are on this tablet's menu and still for sale,
 * in the menu's order. The ones "Agotar platillos con ..." ticks.
 */
export function agotableDishes(
  sections: readonly MenuSection[] | null,
  ids: readonly string[],
): MenuEntry[] {
  const wanted = new Set(ids);
  return (sections ?? []).flatMap((s) => s.items).filter((d) => d.available && wanted.has(d.id));
}

/**
 * TM-2191 (proposed, recommended default, waiter loop r139): the first category with a dish sent
 * to this station, which "Agotar" opens on (Barra: Bebidas). Null when the station has none, and
 * the sheet then keeps its first category.
 */
export function firstSectionFor(
  sections: readonly MenuSection[],
  stationId: string,
): string | null {
  return sections.find((s) => s.items.some((item) => item.stationId === stationId))?.id ?? null;
}

/**
 * The dishes whose name has every word typed, accents forgiven ("pina" finds "Agua de piña"):
 * first those where each word typed starts a word of the name, then those that only contain it.
 * #1877 (proposed, "agotar-varios"): then the dishes whose description says it ("Con aguacate"),
 * because no recipe reaches the POS (recipes are costing data). Every word typed must start a word
 * of the name or the description. A blank search lists nothing.
 */
export function dishesMatching(sections: readonly MenuSection[], query: string): MenuEntry[] {
  const typed = wordsOf(query);
  if (typed.length === 0) return [];
  const starts: MenuEntry[] = [];
  const contains: MenuEntry[] = [];
  // TODO: #1880 match the recipe's ingredient names once the snapshot carries them (names only)
  const described: MenuEntry[] = [];
  for (const item of sections.flatMap((section) => section.items)) {
    const words = wordsOf(item.name);
    if (typed.every((part) => words.some((word) => word.startsWith(part)))) starts.push(item);
    else if (typed.every((part) => words.some((word) => word.includes(part)))) contains.push(item);
    else {
      const all = [...words, ...wordsOf(item.description ?? '')];
      if (typed.every((part) => all.some((word) => word.startsWith(part)))) described.push(item);
    }
  }
  return [...starts, ...contains, ...described];
}

export const MONTHS = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];

/** The wall date (yyyy-mm-dd) and time (hh:mm, 24 h) of an instant in a time zone. */
export function wall(ms: number, timeZone: string): { date: string; time: string } {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  for (const part of format.formatToParts(new Date(ms))) parts[part.type] = part.value;
  return {
    date: `${parts.year ?? ''}-${parts.month ?? ''}-${parts.day ?? ''}`,
    time: `${parts.hour ?? ''}:${parts.minute ?? ''}`,
  };
}

/** "05:00:00" or "05:00" as people read it: "5:00". */
export function cutoffLabel(cutoff: string): string {
  const [h = '5', m = '00'] = cutoff.split(':');
  return `${String(Number(h))}:${m}`;
}

/** Where a sold-out line reads its names and clock: the staff's names and the location's zone. */
export interface SoldOutPlace {
  names: ReadonlyMap<string, string>;
  timeZone: string;
  cutoff: string;
  /** #1740: the location the tablet is paired to, when its row was read. */
  locationId?: string;
}

/**
 * #1728 (proposed, "agotado-por-hoy"): who marked a dish, when and for how long, as the "Agotados"
 * list says it: "Toño · 21:04 · por hoy". A mark of another calendar day names it ("Toño · 24 dic
 * 21:04 · hasta que lo quiten"); a person this tablet does not know, or the back office, is left
 * out, and so is the time of a mark the server kept no clock for.
 */
export function soldOutMeta(
  item: Pick<MenuEntry, 'soldOut'>,
  place: SoldOutPlace,
  serverNowMs: number,
  words: { day: string; kept: string; join: (parts: readonly string[]) => string },
): string {
  const mark = item.soldOut;
  const parts: string[] = [];
  const who = mark?.by == null ? undefined : place.names.get(mark.by);
  if (who !== undefined) parts.push(who);
  const since = mark?.since == null ? Number.NaN : Date.parse(mark.since);
  if (!Number.isNaN(since)) {
    const at = wall(since, place.timeZone);
    const today = wall(serverNowMs, place.timeZone).date;
    const [, month = '01', day = '01'] = at.date.split('-');
    parts.push(
      at.date === today
        ? at.time
        : `${String(Number(day))} ${MONTHS[Number(month) - 1] ?? ''} ${at.time}`,
    );
  }
  parts.push(mark?.ends_at != null ? words.day : words.kept);
  return words.join(parts);
}

/** The staff's names and the location's zone, cutoff and id, as this tablet holds them. */
export async function readSoldOutPlace(db: LocalDb): Promise<SoldOutPlace> {
  const staff = await db.query(`SELECT id, name FROM staff`);
  // #1776: a row it cannot read is none: the names stay, the zone and cutoff are the defaults
  const location = await readDayRule(db);
  return {
    names: new Map(staff.map((s) => [String(s.id), String(s.name)])),
    timeZone: location?.timezone ?? 'America/Mexico_City',
    cutoff: location?.business_day_cutoff ?? '05:00',
    ...(location?.id === undefined ? {} : { locationId: location.id }),
  };
}

/** The staff's names and the location's zone and cutoff, read again after every sync. */
export function useSoldOutPlace(): SoldOutPlace | null {
  const { changes } = useSyncState();
  const [place, setPlace] = useState<SoldOutPlace | null>(null);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readSoldOutPlace)
      .then(
        (read) => {
          if (!stopped) setPlace(read);
        },
        () => {
          if (!stopped) setPlace(null);
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return place;
}

/** The menu, read again after every sync and every mark made on this tablet. Null until read. */
export function useMarkMenu(): MenuSection[] | null {
  const { changes, hasSnapshot } = useSyncState();
  const marks = useSyncExternalStore(markWrites.subscribe, markWrites.getCount);
  const [sections, setSections] = useState<MenuSection[] | null>(null);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => (hasSnapshot === false ? [] : readMenu(db)))
      .then(
        (read) => {
          if (!stopped) setSections(read);
        },
        () => {
          // No database yet: nothing to list; the next sync reads again.
          if (!stopped) setSections([]);
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes, hasSnapshot, marks]);
  return sections;
}
