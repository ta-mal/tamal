import type { Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { originOf } from './foldIds';

/**
 * #1444, #1445: what a table's dishes should charge once every tablet is back, worked out from
 * what the people did, not from the bills (the oracle of `foldWorld.test.ts`).
 *
 * Every line a person rang is a version of its dish (the first one, a change of one, or the rest
 * of a partial void of one); a fold's copy is the same version on another bill. The single-bill
 * rules (contract 5.1 rule 10) then apply to the versions of a dish wherever they went:
 * - a version taken off (a person's void of any of its lines) never counts;
 * - of the rest, the sent ones count;
 * - with none sent, of the versions no live version changed, the one born last counts (by its
 *   own `created_at`, not when a fold copied it).
 * A change made on a version nobody had taken off yet is a new live version, so a take-off of
 * the version it came from does not take it off.
 *
 * A take-off of a line that another tablet folded away while it still saw it live (a race of a
 * void and a fold, #1447) takes the version off when it is the earlier of the two voids (the one
 * that stands) and is lost when the fold's move came first.
 *
 * A dish is left out (`null`) when the people's acts conflict even on one bill: such a race on a
 * bill folded into a bill that was folded on in turn, a version changed while another tablet
 * sent it, or two sent versions (both count and the bill is flagged `sync_conflict` for a
 * person).
 */

interface Version {
  id: string;
  dish: string;
  parent: string | null;
  born: number;
  qty: number;
}

export interface Expected {
  lines: number;
  qty: number;
}

/** The lines of `after` that got a void `before` did not have. */
export function newlyVoided(before: Order | undefined, after: Order): OrderLine[] {
  const was = new Map((before?.lines ?? []).map((line) => [line.id, line]));
  return (after.lines ?? []).filter((line) => line.void != null && was.get(line.id)?.void == null);
}

/** The lines of `after` that `before` did not have. */
export function added(before: Order, after: Order): OrderLine[] {
  const was = new Set((before.lines ?? []).map((line) => line.id));
  return (after.lines ?? []).filter((line) => !was.has(line.id));
}

export class History {
  private readonly versions = new Map<string, Version>();
  private readonly sent = new Set<string>();
  /** Versions taken off, by the bill and line each take-off voided, and when (ms). */
  private readonly offs: { bill: string; line: string; version: string; at: number }[] = [];
  /** When a fold or a rescue voided a line as moved (ms), by `bill:line`. */
  private readonly moved = new Map<string, number[]>();
  /** The bills each folded bill went into, by its id. */
  private readonly into = new Map<string, Set<string>>();

  /** A person rang `line` on `bill`: a version of its own, changing `parent` (a version) or not. */
  rung(line: OrderLine, parent: string | null): void {
    this.versions.set(line.id, {
      id: line.id,
      dish: line.menu_item_id,
      parent,
      born: Date.parse(line.created_at),
      qty: Number(line.qty),
    });
  }

  /** The version `line` of `bill` is. */
  static versionOf(bill: Order, line: OrderLine): string {
    return originOf(bill, line).line;
  }

  wasSent(bill: Order, lines: readonly OrderLine[]): void {
    for (const line of lines) this.sent.add(History.versionOf(bill, line));
  }

  tookOff(bill: Order, lines: readonly OrderLine[]): void {
    for (const line of lines) {
      const version = History.versionOf(bill, line);
      const at = Date.parse(line.void?.at ?? '');
      this.offs.push({ bill: bill.id, line: line.id, version, at });
    }
  }

  wasMoved(bill: Order, lines: readonly OrderLine[]): void {
    for (const line of lines) {
      const key = `${bill.id}:${line.id}`;
      this.moved.set(key, [...(this.moved.get(key) ?? []), Date.parse(line.void?.at ?? '')]);
    }
    if (bill.merged_into_order_id != null) {
      const into = this.into.get(bill.id) ?? new Set<string>();
      this.into.set(bill.id, into.add(bill.merged_into_order_id));
    }
  }

  /** What each dish (by menu item) should charge, or null when it is left out (see the top). */
  expected(dishes: readonly string[]): (Expected | null)[] {
    const folded = new Set([...this.moved.keys()].map((key) => key.split(':')[0]));
    const off = new Set<string>();
    const raced = new Set<string | undefined>();
    for (const each of this.offs) {
      const moves = this.moved.get(`${each.bill}:${each.line}`);
      if (moves === undefined) {
        off.add(each.version);
        continue;
      }
      // #1447: a take-off that raced a fold stands when it is the earlier void (the server keeps
      // the earliest), and the tablet that rang the dish carries it on to the fold's copy; one
      // the fold's move came before is lost (the dish stays on the bill that stays). A fold into
      // a bill that was folded on in turn is left out.
      if (each.at >= Math.min(...moves)) continue;
      const chained = [...(this.into.get(each.bill) ?? [])].some((bill) => folded.has(bill));
      if (chained) raced.add(this.versions.get(each.version)?.dish);
      else off.add(each.version);
    }
    return dishes.map((dish) => {
      if (raced.has(dish)) return null;
      const all = [...this.versions.values()].filter((v) => v.dish === dish);
      const alive = all.filter((v) => !off.has(v.id));
      const sentAlive = alive.filter((v) => this.sent.has(v.id));
      const changedWhileSent = all.some(
        (v) => v.parent !== null && this.sent.has(v.parent) && !this.sent.has(v.id),
      );
      if (sentAlive.length > 1 || changedWhileSent) return null;
      let counting = sentAlive;
      if (counting.length === 0) {
        const named = new Set(alive.map((v) => v.parent));
        const heads = alive.filter((v) => !named.has(v.id));
        const last = [...heads].sort((a, b) => a.born - b.born || (a.id < b.id ? -1 : 1)).pop();
        counting = last === undefined ? [] : [last];
      }
      return { lines: counting.length, qty: counting.reduce((n, v) => n + v.qty, 0) };
    });
  }
}

/** What each dish charges on the open bills of `server`: lines that count and their quantity. */
export function chargedNow(
  server: ReadonlyMap<string, Order>,
  dishes: readonly string[],
): Expected[] {
  const lines = [...server.values()]
    .filter((order) => order.status === 'open')
    .flatMap((order) => order.lines ?? [])
    .filter(counts);
  return dishes.map((dish) => {
    const mine = lines.filter((line) => line.menu_item_id === dish);
    return { lines: mine.length, qty: mine.reduce((n, line) => n + Number(line.qty), 0) };
  });
}
