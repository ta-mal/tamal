import type { Order } from '@tamal/api-client';
import { moveRefusal, type MoveRefusal } from './activeCheck';
import { type Actor, eventOf, instantOf, PosError, saved } from './orderDocs';

/**
 * #1737 "Pasar a Cuenta 2": the dish `lineId` goes whole onto the check `to` of a split by dish.
 * It is the line's `check` fact (contract section 5, client rule 5): `check_id`, its share
 * emptied, and a new `changed_at.check` at least 1 ms past the one it replaces, so the server
 * merges it fact by fact, the later clock winning. Nothing else changes (not the checks, not
 * `changed_at.split`, no payment); a `split_changed` event says which dish went where. Refused,
 * in words the waiter reads (`S.pos.errors.move_*`), for a dish on a check with a payment
 * standing, a check with one, and the rest of `moveRefusal`.
 */
const CODES: Readonly<Record<MoveRefusal, string>> = {
  closed: 'order_not_open',
  not_split: 'move_not_split',
  line_gone: 'move_line_gone',
  not_in_split: 'move_not_in_split',
  same_check: 'move_same_check',
  line_paid: 'move_line_paid',
  check_paid: 'move_check_paid',
};

export function moveLineTo(order: Order, lineId: string, to: string, actor: Actor): Order {
  const found = moveRefusal(order, lineId, to);
  if (found.refused !== null) {
    throw new PosError(CODES[found.refused], `the dish cannot go to that check: ${found.refused}`);
  }
  const at = instantOf(actor.now);
  const target = order.checks.find((c) => c.id.toLowerCase() === to.toLowerCase());
  const same = (line: { id: string }) => line.id.toLowerCase() === lineId.toLowerCase();
  // The event names the line as stored, never as the caller spelled it.
  const moved = (order.lines ?? []).find(same)?.id ?? lineId;
  const lines = (order.lines ?? []).map((line) => {
    if (!same(line)) return line;
    const before = Date.parse(line.changed_at?.check ?? '');
    const clock = instantOf(Number.isNaN(before) ? actor.now : Math.max(actor.now, before + 1));
    return {
      ...line,
      check_id: target?.id ?? to,
      share_check_ids: [],
      changed_at: { ...line.changed_at, check: clock },
    };
  });
  return saved(order, at, { lines }, [
    eventOf('split_changed', actor, at, {
      split_mode: 'by_item',
      moved: [moved],
      ...(target === undefined ? {} : { to: target.seq }),
    }),
  ]);
}
