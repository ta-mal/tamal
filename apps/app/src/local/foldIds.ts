import type { Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { liveLineIds } from './orderDocs';

/**
 * #1431: ids of what a fold of one bill into another writes, made from the two bills, so every
 * tablet that makes the same fold writes the same facts (the server adds them by id, once).
 */

/** A fixed id for what a join of `source` into `target` writes: the same on every tablet. */
export async function stableId(...parts: string[]): Promise<string> {
  const bytes = new TextEncoder().encode(`tamal-join:${parts.join(':')}`);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 16);
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50; // version 5 (named)
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80; // variant
  const hex = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type Read = (orderId: string) => Promise<Order | null>;

/**
 * When `line` on `bill` is the copy a fold with ids made from the bills wrote (a dish of a bill
 * merged into `bill`), the id of the dish it copies; else null.
 */
export async function foldOrigin(read: Read, bill: Order, line: OrderLine): Promise<string | null> {
  for (const event of bill.events ?? []) {
    const fromId = event.kind === 'merged_in' ? event.data?.from_order_id : undefined;
    if (typeof fromId !== 'string') continue;
    const from = await read(fromId);
    for (const original of from?.lines ?? []) {
      if ((await stableId('line', original.id, bill.id)) === line.id) return original.id;
    }
  }
  return null;
}

/**
 * The dishes of `source` (by line id) that `target` already holds: two tablets folded one bill,
 * one into each of the two (the maker into its own bill while away, another tablet's tap into
 * this one), so each holds a copy of the same dish. A join of the two voids them on `source`
 * and copies them no second time.
 */
export async function alreadyOn(read: Read, source: Order, target: Order): Promise<Set<string>> {
  const there = new Set<string>();
  for (const line of (source.lines ?? []).filter(counts)) {
    const origin = await foldOrigin(read, source, line);
    if (origin !== null && stillHolds(target, await stableId('line', origin, target.id))) {
      there.add(line.id);
    }
  }
  return there;
}

/**
 * Where the dish of line `lineId` stands on `bill` now: the line itself, the newer version that
 * superseded it (a changed dish), or the line that holds the rest of a partial void (#1302),
 * followed to the end. A version voided as unsent when a newer one was voided (`offTheOrder`)
 * leads to that newer version. Undefined when the bill has no such line.
 */
export function dishEnd(bill: Order, lineId: string): OrderLine | undefined {
  const lines = bill.lines ?? [];
  const byId = new Map(lines.map((line) => [line.id, line]));
  let line = byId.get(lineId);
  for (let step = 0; line !== undefined && step < 16; step += 1) {
    const at = line;
    const rest = at.void != null ? [...liveLineIds(bill, [at.id])][0] : undefined;
    const next =
      at.void == null
        ? (at.superseded_by ?? undefined)
        : rest !== undefined && rest !== at.id
          ? rest
          : lines.find((each) => each.replaces_line_id === at.id && each.id !== at.id)?.id;
    if (next === undefined) return at;
    line = byId.get(next);
  }
  return line;
}

/**
 * Whether `bill` still charges the dish of line `lineId` (`dishEnd` counts). A copy someone took
 * off the bill holds nothing; one a partial void left the rest of holds that rest.
 */
export function stillHolds(bill: Order, lineId: string): boolean {
  const end = dishEnd(bill, lineId);
  return end !== undefined && counts(end);
}
