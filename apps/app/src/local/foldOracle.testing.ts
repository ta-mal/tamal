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
 * A dish is left out (`null`) when the people's acts conflict even on one bill: a take-off of
 * a line that another tablet folded away while it still saw it live (a race of a void and a
 * fold, the void may not stand), a version changed while another tablet sent it, or two sent
 * versions (both count and the bill is flagged `sync_conflict` for a person).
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
  /** Versions taken off, by the bill and line each take-off voided. */
  private readonly offs: { bill: string; line: string; version: string }[] = [];
  /** `bill:line` of every line a fold or a rescue voided as moved. */
  private readonly moved = new Set<string>();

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
      this.offs.push({ bill: bill.id, line: line.id, version: History.versionOf(bill, line) });
    }
  }

  wasMoved(bill: Order, lines: readonly OrderLine[]): void {
    for (const line of lines) this.moved.add(`${bill.id}:${line.id}`);
  }

  /** What each dish (by menu item) should charge, or null when it is left out (see the top). */
  expected(dishes: readonly string[]): (Expected | null)[] {
    const off = new Set(this.offs.map((each) => each.version));
    const raced = new Set(
      this.offs
        .filter((each) => this.moved.has(`${each.bill}:${each.line}`))
        .map((each) => this.versions.get(each.version)?.dish),
    );
    return dishes.map((dish) => {
      // TODO: #1447 judge a take-off that raced a fold once the rescue carries it.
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
