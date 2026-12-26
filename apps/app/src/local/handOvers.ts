import type { Order } from '@tamal/api-client';
import { vouchedIds } from '../modules/pos/order/allergy';

/**
 * #1602 (proposed, recommended default): who held an order, from the hand-overs the server can
 * verify, never from `assigned_to`. A hand-over (`waiter_changed`) counts only when the server did
 * not mark it `unproven` (its maker had a PIN session and was its giver, its receiver or a
 * manager, and it is not dated ahead of the server's clock) or a manager vouched for it
 * (`event_vouched`), and its `from` held the table by the hand-overs counted before it: the chain
 * starts with who opened the order and takes, each time, the earliest (by clock, then id) from
 * whoever holds it, so two quick hand-overs whose clocks came out reversed (#1275) still chain in
 * their real order. A vouched one counts whoever holds the table. Each takes effect at its clock,
 * never before the one before it in the chain, so a backdated hand-over never reaches into an
 * earlier holder's time. The rest move no tip (the server flags the order `hand_over_unverified`,
 * and a payout of a tip they put in doubt `tip_not_theirs`). The server's
 * `tamal_pos_core.hand_overs`.
 */

interface Move {
  id: string;
  at: number;
  from: string;
  to: string;
  vouched: boolean;
}

/** A counted hand-over: from `at` (never before the one before it) the table is `to`'s. */
export interface HandOver {
  id: string;
  at: number;
  to: string;
}

/** The canonical lowercase spelling of an id, as the server's `canonical_staff` takes it. */
export const CANONICAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function countedHandOvers(order: Order): HandOver[] {
  const vouched = vouchedIds(order);
  const moves: Move[] = (order.events ?? [])
    .flatMap((e) => {
      const { from, to } = e.data ?? {};
      const counts = e.unproven !== true || vouched.has(e.id);
      return e.kind === 'waiter_changed' &&
        typeof from === 'string' &&
        typeof to === 'string' &&
        counts
        ? [{ id: e.id, at: Date.parse(e.at), from, to, vouched: vouched.has(e.id) }]
        : [];
    })
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // by giver, in clock order; a vouched one may be taken whoever holds the table
  const byFrom = new Map<string, number[]>();
  const forced: number[] = [];
  moves.forEach((m, i) => {
    if (m.vouched) forced.push(i);
    else {
      const queue = byFrom.get(m.from) ?? [];
      queue.push(i);
      byFrom.set(m.from, queue);
    }
  });
  const heads = new Map<string, number>();
  let nextForced = 0;
  let holder: string = order.opened_by;
  let since: number | null = null;
  const chain: HandOver[] = [];
  for (;;) {
    const mine = byFrom.get(holder) ?? [];
    const head = heads.get(holder) ?? 0;
    const own = head < mine.length ? mine[head] : undefined;
    const vouch = nextForced < forced.length ? forced[nextForced] : undefined;
    if (own === undefined && vouch === undefined) return chain;
    const i = Math.min(own ?? Infinity, vouch ?? Infinity);
    if (i === vouch) nextForced += 1;
    else heads.set(holder, head + 1);
    const m = moves[i];
    if (m === undefined) return chain;
    since = since === null ? m.at : Math.max(since, m.at);
    chain.push({ id: m.id, at: since, to: m.to });
    holder = m.to;
  }
}

/**
 * Who held the order when it was paid at `atMs`: who opened it, then each counted hand-over's `to`
 * from when it took effect (`countedHandOvers`). A tip stays with the person who served the table
 * when it was paid, even if the table is handed over later. A `to` that is not an id in its
 * canonical lowercase spelling is nobody (null), as on the server. The server's `waiter_at`.
 */
export function waiterAt(order: Order, atMs: number): string | null {
  let who: string = order.opened_by;
  for (const move of countedHandOvers(order)) {
    if (move.at > atMs) break;
    who = move.to;
  }
  return CANONICAL_ID.test(who) ? who : null;
}
