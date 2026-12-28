import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { type Actor, cameToNothing, cancelOrder, PosError, uuidv7 } from './orderDocs';
import type { DishInput } from './orderStore';

/**
 * #1922 (proposed, recommended default (waiter loop r74) "liberar-mesa"; contract 03 section 5.1
 * rule 3 and section 5.2 `sync_conflict`): a table opened by mistake goes back to free.
 *
 * The release is the existing `cancelled` event of a bill nothing came of (no manager, contract
 * 5.2), marked `data.released: true`. The status only moves forward, so it stands on every
 * tablet; a dish another tablet added or sent meanwhile is kept on the bill by id, and the
 * server holds the bill `sync_conflict` for a person (`releasedOverALine`, the server's
 * `tamal_pos_core.release`; both read `packages/api-contracts/vectors/table_release.json`).
 * "Deshacer" is never a reopening: it opens a new bill on the table with the same dishes.
 */

/** The reason the release's `cancelled` event gives, as the one-tap "Cancelar cuenta" does. */
export const RELEASE_REASON = 'opened_by_mistake';

const MAX_CYCLE = 9999;

const counts = (line: OrderLine): boolean => line.void == null && line.superseded_by == null;

/** A `cancelled` event a tablet made to free the table, approved by nobody. */
export function isRelease(event: OrderEvent): boolean {
  return event.kind === 'cancelled' && event.data?.released === true && event.authorized_by == null;
}

/** The cycle an event names in `data.cycle`: a whole number, else none (an old tablet's). */
function cycleOf(event: OrderEvent): number | null {
  const cycle = event.data?.cycle;
  // The server's `event_cycle`: a whole number from 0 to its `MAX_COUNT` (9999).
  return typeof cycle === 'number' && Number.isInteger(cycle) && cycle >= 0 && cycle <= MAX_CYCLE
    ? cycle
    : null;
}

/** The order's cycle: its `reopen_count`, or the highest a `reopened` event started. */
function currentCycle(order: Order): number {
  const started = (order.events ?? [])
    .filter((e) => e.kind === 'reopened')
    .map(cycleOf)
    .filter((c): c is number => c !== null);
  return Math.max(order.reopen_count ?? 0, ...started);
}

/**
 * The bill stands cancelled by a release of its cycle and a dish is on it: another tablet added
 * or sent it where the releasing tablet saw none (the server holds it `sync_conflict`). A
 * person's own cancel of the cycle leaves its unsent dishes on the bill on purpose.
 */
export function releasedOverALine(order: Order): boolean {
  return standsReleased(order) && (order.lines ?? []).some(counts);
}

/**
 * A released table nothing came of: no dish on it, nothing ever sent, no payment at all. The
 * corte and the day's sales count it as no ticket, as the server's `released_to_nothing` does.
 */
export function releasedToNothing(order: Order): boolean {
  return standsReleased(order) && cameToNothing(order) && !(order.lines ?? []).some(counts);
}

/** Every `cancelled` event of the bill's cycle (or with none: an old tablet's) is a release. */
export function standsReleased(order: Order): boolean {
  if (order.status !== 'cancelled') return false;
  const cycle = currentCycle(order);
  const standing = (order.events ?? []).filter(
    (e) => e.kind === 'cancelled' && (cycleOf(e) === cycle || cycleOf(e) === null),
  );
  return standing.length > 0 && standing.every(isRelease);
}

/**
 * "Liberar mesa" may free the table: an open bill of a table with no dish left on it, nothing
 * ever sent to a station and no payment at all (a reversed one counts), so the cancel takes
 * nothing back and needs no manager.
 */
export function canFreeTable(order: Order): boolean {
  return (
    order.status === 'open' &&
    order.table_id != null &&
    !(order.lines ?? []).some(counts) &&
    cameToNothing(order)
  );
}

/**
 * The table frees itself when its last unsent dish goes: as `canFreeTable`, and the waiter set
 * nothing else on purpose (guests counted, a table note, an allergy, a discount), which keeps
 * the table open as today; "Liberar mesa" on the table's menu frees those.
 */
export function freesItself(order: Order): boolean {
  return (
    canFreeTable(order) &&
    order.guests == null &&
    (order.note ?? '').trim() === '' &&
    order.discount == null &&
    !(order.events ?? []).some((e) => e.kind === 'table_allergy')
  );
}

/**
 * The release this device just made of `order`, if its standing end is one: the screen that took
 * the last dish off then shows the table as free, with "Deshacer".
 */
export function releasedOn(order: Order, deviceId: string | undefined): OrderEvent | null {
  if (order.status !== 'cancelled' || deviceId === undefined) return null;
  const last = (order.events ?? []).filter((e) => e.kind === 'cancelled').at(-1);
  return last !== undefined && isRelease(last) && last.device_id === deviceId ? last : null;
}

/**
 * What "Deshacer" puts back on the table: the dishes the release's save took off (the same
 * instant), the newest version of each, as the waiter would add them again. A dish whose price
 * a manager allowed, or with a discount, has a proof for that one line only, so it is left out.
 */
export function undoDishes(order: Order, release: OrderEvent): DishInput[] {
  const taken = (order.lines ?? []).filter(
    (l) => l.sent_at == null && l.void?.at === release.at && l.void.reason_code === 'not_sent',
  );
  const replaced = new Set(taken.map((l) => l.replaces_line_id).filter((x) => x != null));
  return taken
    .filter((l) => !replaced.has(l.id) && l.price_approval == null && l.discount == null)
    .map((l) => ({
      menuItemId: l.menu_item_id,
      ...(/^\d+$/.test(l.qty) ? { qty: Number(l.qty) } : { weightKg: l.qty }),
      unitPrice: l.price,
      options: (l.modifiers ?? []).map((m) => ({ optionId: m.option_id, qty: m.qty ?? 1 })),
      note: l.note ?? null,
      allergy: l.allergy ?? null,
      seat: l.seat ?? null,
    }));
}

/** Frees the table: the bill is cancelled with the release mark. Refused unless it may be. */
export function releaseOrder(order: Order, actor: Actor): Order {
  if (!canFreeTable(order)) {
    throw new PosError('table_not_empty', `order ${order.folio} still has something on it`);
  }
  return cancelOrder(
    order,
    {
      eventId: uuidv7(actor.now),
      reasonCode: RELEASE_REASON,
      authorizedBy: '',
      authorizationProof: '',
      released: true,
    },
    actor,
  );
}
