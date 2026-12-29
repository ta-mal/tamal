import type { Order } from '@tamal/api-client';
import { type Actor, instantOf, PosError, requireOpen, saved, textOrNull } from './orderDocs';
import { later } from './transferDocs';

/**
 * #1883 "Nota de mesa" (proposed, recommended default, waiter loop r62): a note for the whole
 * table ("Silla para bebé", "Cumpleaños"), the order's `note`. Everybody sees it: the order's
 * bar, the Mesas tile, and the top of the kitchen ticket and of Cocina.
 */

/** The longest table note: the contract's `Note`. A longer one is refused, never cut. */
export const TABLE_NOTE_MAX = 500;

/**
 * The parts of a table note, as its quick chips add and take them off: split at ", " and at the
 * " / " a table join puts between two tables' notes (`mergeOrders`).
 */
const partsOf = (note: string | null): string[] =>
  (note ?? '')
    .split(/,|\s\/\s/u)
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * A quick chip tapped on a table note: added after what is there ("Silla para bebé, Cumpleaños"),
 * or taken off when it is already there. Nothing left: no note (null).
 */
export function toggleTableNote(note: string | null, chip: string): string | null {
  const parts = partsOf(note);
  const next = parts.includes(chip) ? parts.filter((part) => part !== chip) : [...parts, chip];
  return next.length === 0 ? null : next.join(', ');
}

/** Whether a quick chip is in the table note (its chip shows pressed). */
export const hasChip = (note: string | null, chip: string): boolean => partsOf(note).includes(chip);

/**
 * Sets the note of an open table order, or clears it (null or blank). The note is a fact with its
 * own clock, `changed_at.note`, and no event (contract section 5.1): the clock is this tablet's
 * now, or 1 ms after the clock it replaces when that one is ahead, so two tablets end alike in
 * any order of arrival. The same note again changes nothing.
 */
export function setTableNote(order: Order, note: string | null, actor: Actor): Order {
  requireOpen(order);
  if (order.table_id == null) {
    throw new PosError('not_dine_in', 'an order with no table has no table note');
  }
  const clean = textOrNull(note);
  if ((order.note ?? null) === clean) return order;
  return saved(order, instantOf(actor.now), {
    note: clean,
    changed_at: { ...order.changed_at, note: later(order.changed_at?.note, actor.now) },
  });
}
