import type { TabletStatus } from '@tamal/api-client';
import { TABLETS_ES as T } from '../shell/tabletsStrings';

/**
 * #1927 (proposed, recommended default "tablets-al-dia"; waiter loop r77): at closing a manager
 * asks "¿todo al día?" of every tablet of the location, not only the one in her hand (the sync
 * chip speaks for this tablet alone). The server answers (`GET /v1/locations/{id}/tablets`): each
 * tablet's name, whether it heard from it lately by its own clock, when, and what its latest pull
 * said it had not sent. It tells only someone who may reopen
 * (`tamal_pos_core.tablets.may_see_tablets`), and the tablet asks only for such a person. Here
 * the tablet only puts the answer in words.
 */
export const SEES_TABLETS = 'pos.reopen';

/** May a holder of `permissions` ask how the location's tablets are? */
export function maySeeTablets(permissions: readonly string[]): boolean {
  return permissions.includes(SEES_TABLETS);
}

/** How often the open panel asks again: a tablet pulls every 5 s, the server notes it each minute. */
export const TABLETS_EVERY_MS = 15_000;

const holds = (t: TabletStatus): boolean => t.unsent !== null && t.unsent > 0;
/** Connected, and the server does not know its count: never "al día" (skeptic review r1). */
const unknown = (t: TabletStatus): boolean => t.connected && t.unsent === null;

export interface TabletsSummary {
  text: string;
  /** Nothing to do: every tablet is connected with nothing known waiting. */
  ok: boolean;
}

/**
 * The panel's one line: "Todas las tablets al día", or what is not: the tablets whose last report
 * holds something not uploaded, then those the server has not heard from lately (with nothing
 * known waiting), then those connected whose count it does not know (a push that began and never
 * answered empties the report, and an older app sends none): none of those is "al día".
 */
export function tabletsSummary(items: readonly TabletStatus[]): TabletsSummary {
  if (items.length === 0) return { text: T.none, ok: true };
  const holding = items.filter(holds).length;
  const offline = items.filter((t) => !holds(t) && !t.connected).length;
  const unsure = items.filter(unknown).length;
  if (holding === 0 && offline === 0 && unsure === 0) return { text: T.allSynced, ok: true };
  const parts = [
    ...(holding > 0 ? [T.unsentTablets(holding)] : []),
    ...(offline > 0 ? [T.offlineTablets(offline)] : []),
    ...(unsure > 0 ? [T.unknownTablets(unsure)] : []),
  ];
  return { text: parts.join(' · '), ok: false };
}

export interface TabletRow {
  name: string;
  /** "Al día", "Conectada", "Sin conexión desde 18:40". */
  state: string;
  /** "2 sin subir", or null when nothing is known to wait. */
  unsent: string | null;
  ok: boolean;
}

function dayOf(iso: string, timeZone: string | undefined): string {
  return new Date(iso).toLocaleDateString('es-MX', { timeZone });
}

function clock(iso: string, timeZone: string | undefined): string {
  return new Date(iso).toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  });
}

/** When the server last heard from it: the time today, else the day and the time. */
function since(lastSeen: string, now: string, timeZone: string | undefined): string {
  if (dayOf(lastSeen, timeZone) === dayOf(now, timeZone)) return clock(lastSeen, timeZone);
  const day = new Date(lastSeen)
    .toLocaleDateString('es-MX', { day: 'numeric', month: 'short', timeZone })
    .replace('.', '');
  return `el ${day}, ${clock(lastSeen, timeZone)}`;
}

/**
 * One tablet in words. `now` is the server's clock of the answer (`server_time`), so "today" is
 * never this tablet's clock alone; `timeZone` is for tests (the tablet's own zone otherwise, as
 * Caja's times).
 */
export function tabletRow(t: TabletStatus, now: string, timeZone?: string): TabletRow {
  const waiting = holds(t);
  const state = t.connected
    ? waiting
      ? T.connected
      : unknown(t)
        ? T.unconfirmed
        : T.synced
    : t.last_seen_at === null
      ? T.neverSeen
      : T.offlineSince(since(t.last_seen_at, now, timeZone));
  return {
    name: t.this_device ? `${t.name} · ${T.thisOne}` : t.name,
    state,
    unsent: waiting && t.unsent !== null ? T.unsent(t.unsent) : null,
    ok: t.connected && !waiting && !unknown(t),
  };
}

/**
 * Rows that need a look first (holding sales, then offline, then unconfirmed), each group by the
 * server's order.
 */
export function attentionFirst(items: readonly TabletStatus[]): TabletStatus[] {
  const rank = (t: TabletStatus) => (holds(t) ? 0 : !t.connected ? 1 : unknown(t) ? 2 : 3);
  return items
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i)
    .map(({ t }) => t);
}
