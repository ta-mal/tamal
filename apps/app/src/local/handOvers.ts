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
 * their real order. Of two from the same holder in one time with the table (no hand-over back to
 * her between their clocks), one made by its receiver never beats a later one made by the giver or
 * a manager. A vouched one counts whoever holds the table. Each takes effect at its clock, never
 * before the one before it in the chain. After a marked hand-over from whoever held the table, its
 * tips are nobody's until the next counted one. The server's `tamal_pos_core.hand_overs`.
 */

interface Move {
  id: string;
  at: number;
  from: string;
  to: string;
  vouched: boolean;
  /** Made by its `to`, not its `from` (a receiver taking the table, a "Deshacer"). */
  byReceiver: boolean;
}

/** A counted hand-over: from `at` (never before the one before it) the table is `to`'s. */
export interface HandOver {
  id: string;
  at: number;
  to: string;
}

function movesOf(order: Order, vouched: ReadonlySet<string>): Move[] {
  return (order.events ?? [])
    .flatMap((e) => {
      const { from, to } = e.data ?? {};
      const counts = e.unproven !== true || vouched.has(e.id);
      return e.kind === 'waiter_changed' &&
        typeof from === 'string' &&
        typeof to === 'string' &&
        counts
        ? [
            {
              id: e.id,
              at: Date.parse(e.at),
              from,
              to,
              vouched: vouched.has(e.id),
              byReceiver: e.by === to && to !== from,
            },
          ]
        : [];
    })
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function countedHandOvers(order: Order): HandOver[] {
  const moves = movesOf(order, vouchedIds(order));
  // by giver, in clock order; a vouched one may be taken whoever holds the table
  const byFrom = new Map<string, number[]>();
  const forced: number[] = [];
  const toTimes = new Map<string, number[]>();
  moves.forEach((m, i) => {
    if (m.vouched) forced.push(i);
    else {
      const queue = byFrom.get(m.from) ?? [];
      queue.push(i);
      byFrom.set(m.from, queue);
    }
    const times = toTimes.get(m.to) ?? [];
    times.push(m.at);
    toTimes.set(m.to, times);
  });
  // for each queue position, the next position whose hand-over is not by its receiver
  const strongAfter = new Map<string, (number | null)[]>();
  for (const [from, queue] of byFrom) {
    const after: (number | null)[] = new Array<number | null>(queue.length + 1).fill(null);
    for (let pos = queue.length - 1; pos >= 0; pos -= 1) {
      after[pos] = moves[queue[pos] ?? -1]?.byReceiver === true ? (after[pos + 1] ?? null) : pos;
    }
    strongAfter.set(from, after);
  }
  const heads = new Map<string, number>();
  let nextForced = 0;
  let holder: string = order.opened_by;
  let since: number | null = null;
  const chain: HandOver[] = [];
  for (;;) {
    const queue = byFrom.get(holder) ?? [];
    let head = heads.get(holder) ?? 0;
    let own = head < queue.length ? queue[head] : undefined;
    const later = strongAfter.get(holder)?.[head + 1] ?? null;
    const first = own === undefined ? undefined : moves[own];
    if (first?.byReceiver === true && later !== null) {
      const end = moves[queue[later] ?? -1]?.at ?? first.at;
      // a hand-over back to the holder between them: another time with the table
      const back = (toTimes.get(holder) ?? []).some((t) => t > first.at && t < end);
      if (!back) {
        head = later;
        heads.set(holder, head);
        own = queue[head];
      }
    }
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
 * when it was paid, even if the table is handed over later. Null (nobody) from a hand-over the
 * server marked whose `from` held the table then, until the next counted one: a giver who makes
 * his own hand-over fail the check does not keep the next waiter's tips. The server's `waiter_at`.
 */
export function waiterAt(order: Order, atMs: number): string | null {
  let who: string = order.opened_by;
  let since: number | null = null;
  for (const move of countedHandOvers(order)) {
    if (move.at > atMs) break;
    who = move.to;
    since = move.at;
  }
  const vouched = vouchedIds(order);
  const frozen = (order.events ?? []).some((e) => {
    const from: unknown = e.data?.from;
    const t = Date.parse(e.at);
    return (
      e.kind === 'waiter_changed' &&
      e.unproven === true &&
      !vouched.has(e.id) &&
      from === who &&
      t <= atMs &&
      (since === null || t >= since)
    );
  });
  return frozen ? null : who;
}
