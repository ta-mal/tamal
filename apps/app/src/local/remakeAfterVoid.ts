import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { remadeLine } from './corteRemakes';
import { liveLineIds } from './orderDocs';

/**
 * TM-2195 (proposed, recommended default, waiter loop r140): a "Rehacer" made on a tablet that had
 * not seen another tablet's void of the dish. A remake names a sent line of its order whose void is
 * stamped at or before the remake (to the millisecond), and that left nothing of it standing (no
 * partial void, #1302). The void stands: the bill stays as it left
 * it and nothing comes back on its own. Cocina shows that REHACER cancelled and the tablet that made
 * it tells its waiter (`remakesToTell`). The server's twin is `tamal_pos_core.remake_after_void`
 * (flag `remake_after_void`), held to this by `vectors/remake_after_void.json`. Pure.
 */
export interface RemakeAfterVoid {
  event: OrderEvent;
  line: OrderLine;
}

/** The remakes of `order` made at or after the void of the sent line they name. */
export function remakesAfterVoid(order: Order): RemakeAfterVoid[] {
  return (order.events ?? []).flatMap((event) => {
    const line = remadeLine(order, event);
    if (line?.sent_at == null || line.void == null) return [];
    // A partial void (#1302) leaves the rest of the dish standing on a line of its own.
    // TODO: #2199 a Rehacer of a dish a partial void took part of.
    if (!liveLineIds(order, [line.id]).has(line.id)) return [];
    return Date.parse(event.at) >= Date.parse(line.void.at) ? [{ event, line }] : [];
  });
}

/**
 * What this tablet tells its waiter: the remakes after a void that it made itself (`device_id`)
 * and that nobody here answered yet ("Volver a pedir" or "Entendido", `answered`).
 */
export function remakesToTell(
  order: Order,
  deviceId: string | null | undefined,
  answered: ReadonlySet<string>,
): RemakeAfterVoid[] {
  if (deviceId == null || deviceId === '') return [];
  return remakesAfterVoid(order).filter(
    ({ event }) => event.device_id === deviceId && !answered.has(event.id),
  );
}

/** As "Repetir"'s double-tap guard: taps on the notices closer than this are one tap. */
export const ANSWER_GUARD_MS = 700;

/**
 * Whether a tap on a notice's answer counts: not within `ANSWER_GUARD_MS` of the last answer. An
 * answer hides its notice and the next one moves up under the finger, so the second tap of a
 * double tap would ring a dish nobody asked for.
 */
export function answerAllowed(lastAt: number | null, now: number): boolean {
  return lastAt === null || now - lastAt >= ANSWER_GUARD_MS;
}

const KEY = 'tamal.remakeAfterVoid.answered';
/** The newest answers kept: one service's worth, so the memory never grows without end. */
const KEEP = 200;

/** The remakes this tablet already answered. A browser that refuses storage remembers none. */
export function readAnswered(): Set<string> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Remembers that the waiter answered `eventId`; the set it returns is what to show from now. */
export function saveAnswered(eventId: string): Set<string> {
  const list = [...readAnswered()].filter((id) => id !== eventId);
  list.push(eventId);
  const kept = list.slice(-KEEP);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Kept for this screen only: the notice may come back after a restart.
  }
  return new Set(kept);
}
