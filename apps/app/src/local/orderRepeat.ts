import type { Order, OrderLine } from '@tamal/api-client';
import { MONEY_LIMITS } from '@tamal/money';
import { type Actor, addLine, type LineInput, PosError, requireOpen } from './orderDocs';
import type { DishInput } from './orderStore';

/**
 * "Repetir" (#1241, design 08 section 5.2): the lines of a sent round come back as new unsent
 * lines, with the same options, note and seat. The dish is read from today's menu, so the name,
 * the price and the tax are today's (no `price_changed` hold, contract 5.3 rule 14); a dish
 * that is sold out, archived or gone is skipped and named. A copy is a line of its own: new id,
 * `replaces_line_id` null, and the sent line is never touched (lines are added, never rewritten).
 */

/** Why a line was not repeated: it ran out, it is not on the menu any more, or something else. */
export type SkipWhy = 'sold_out' | 'gone' | 'other';

export interface RepeatResult {
  order: Order;
  /** The ids of the new lines, in the order of the round. */
  added: string[];
  /** How many pieces the new lines hold (a line of 2 is 2). */
  pieces: number;
  /** The dishes left out, once each. */
  skipped: { name: string; why: SkipWhy }[];
}

/** Reads the dish and its groups from the menu on the device (`orderStore`'s `lineInput`). */
export type BuildLine = (input: DishInput, actor: Actor) => Promise<Omit<LineInput, 'merge'>>;

function whyOf(code: string): SkipWhy {
  if (code === 'item_unavailable') return 'sold_out';
  if (code === 'not_found' || code === 'item_archived') return 'gone';
  return 'other';
}

/**
 * A line a repeat can copy: a count (a weight must be weighed again) with no manager's price
 * approval (that proof was for that one line). Anything else is left out as "other".
 */
function copiable(line: OrderLine): boolean {
  return /^\d+$/.test(line.qty) && line.price_approval == null;
}

/** TM-2195: `voided`, "Volver a pedir" a voided dish whose Rehacer the void cancelled. */
export interface RepeatOptions {
  voided?: boolean;
}

/**
 * `checkId` (#1737 "cuenta-activa"): after a split by dish, the check the waiter has current; the
 * copies go there like any dish he adds (`placeNewDish`, which falls back when it has a payment).
 * A voided line is copied only when `options.voided` asks for it (TM-2195); "Repetir" never does.
 */
export async function repeatLines(
  order: Order,
  lineIds: readonly string[],
  actor: Actor,
  build: BuildLine,
  checkId?: string | null,
  options?: RepeatOptions,
): Promise<RepeatResult> {
  requireOpen(order);
  const wanted = new Set(lineIds);
  const sources = (order.lines ?? []).filter(
    (line) =>
      wanted.has(line.id) &&
      (line.void == null || options?.voided === true) &&
      line.superseded_by == null &&
      line.sent_at != null,
  );
  return copyLines(order, sources, actor, build, checkId);
}

/**
 * TM-1844 "Pedir lo mismo": the live dishes of another (closed) bill, in its order, as new
 * unsent lines on `target`, which is open. Same rules as a repeat: new ids, today's menu.
 */
export function copyBillInto(
  target: Order,
  from: Order,
  actor: Actor,
  build: BuildLine,
): Promise<RepeatResult> {
  requireOpen(target);
  const sources = (from.lines ?? []).filter(
    (line) => line.void == null && line.superseded_by == null,
  );
  return copyLines(target, sources, actor, build, null);
}

async function copyLines(
  order: Order,
  sources: readonly OrderLine[],
  actor: Actor,
  build: BuildLine,
  checkId?: string | null,
): Promise<RepeatResult> {
  let next = order;
  const added: string[] = [];
  const skipped: RepeatResult['skipped'] = [];
  let pieces = 0;
  const skip = (name: string, why: SkipWhy) => {
    if (!skipped.some((each) => each.name === name)) skipped.push({ name, why });
  };
  for (const [index, line] of sources.entries()) {
    const count = copiable(line) ? Number(line.qty) : 0;
    if (!Number.isSafeInteger(count) || count < 1 || count > MONEY_LIMITS.maxCount) {
      skip(line.name, 'other');
      continue;
    }
    // One millisecond apart, so the copies keep the order of the round on the ticket.
    const at = { ...actor, now: actor.now + index };
    try {
      const built = await build(
        {
          menuItemId: line.menu_item_id,
          qty: count,
          unitPrice: line.price,
          options: (line.modifiers ?? []).map((modifier) => ({
            optionId: modifier.option_id,
            qty: modifier.qty ?? 1,
          })),
          note: line.note ?? null,
          // #1547: a round repeated for a guest with an allergy keeps the mark.
          allergy: line.allergy ?? null,
          seat: line.seat ?? null,
          checkId: checkId ?? null,
        },
        at,
      );
      const before = next.lines?.length ?? 0;
      next = addLine(next, { ...built, merge: false }, at);
      const made = next.lines?.at(before);
      if (made === undefined) continue;
      added.push(made.id);
      pieces += count;
    } catch (failure) {
      if (!(failure instanceof PosError)) throw failure;
      skip(line.name, whyOf(failure.code));
    }
  }
  return { order: next, added, pieces, skipped };
}
