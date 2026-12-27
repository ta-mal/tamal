import type { Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { type Actor, instantOf, requireOpen, saved } from './orderDocs';
import { later } from './transferDocs';

/**
 * #1714 (proposed, recommended default "en-espera", waiter loop r29): a dish the waiter holds back
 * ("En espera": the mains after the starters) stays held until someone sends it. The hold is a
 * fact of the line (`held`) with its own clock (`changed_at.hold`, the later change wins), so it
 * survives leaving the table, another tablet and a restart. It holds nothing once the line is
 * sent, voided or replaced. The server's copy is `tamal_pos_core.line_hold`; both read
 * `packages/pos-core/tests/vectors/line_hold.json`.
 */

/** The dish waits to be sent later ("En espera"). */
export function onHold(line: OrderLine): boolean {
  return line.held === true && line.sent_at == null && counts(line);
}

/** The dishes on hold: what "Enviar en espera" sends. */
export function waitingLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter(onHold);
}

/** The unsent dishes not on hold: what a plain Enviar sends. */
export function readyLines(order: Order): OrderLine[] {
  return (order.lines ?? []).filter(
    (line) => counts(line) && line.sent_at == null && line.held !== true,
  );
}

/**
 * Holds the unsent dishes named (`held` true) or lets them go (false). A line that was sent,
 * voided or replaced meanwhile, or that already says so, is left as it is; nothing changed:
 * the same order back.
 */
export function holdLines(
  order: Order,
  lineIds: readonly string[],
  held: boolean,
  actor: Actor,
): Order {
  requireOpen(order);
  const ids = new Set(lineIds);
  const before = order.lines ?? [];
  const toChange = (line: OrderLine): boolean =>
    ids.has(line.id) && line.sent_at == null && counts(line) && (line.held === true) !== held;
  if (!before.some(toChange)) return order;
  const lines = before.map((line) =>
    toChange(line)
      ? {
          ...line,
          held,
          changed_at: { ...line.changed_at, hold: later(line.changed_at?.hold, actor.now) },
        }
      : line,
  );
  return saved(order, instantOf(actor.now), { lines });
}
