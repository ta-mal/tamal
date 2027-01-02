import type { Centavos, Order, OrderLine } from '@tamal/api-client';
import { MONEY_LIMITS } from '@tamal/money';
import {
  type Actor,
  type LineInput,
  PosError,
  removeLine,
  replaceLine,
  sameThing,
} from './orderDocs';

/**
 * TM-2129 (waiter loop r123; proposed, recommended default): the owner changed a dish's price
 * while a waiter's line of it was unsent. A line nobody sent takes the menu's price as the tablet
 * has it now, when a pull brings the new menu and again at Enviar; a sent line never changes. The
 * new price is a new version of the line (contract client rule 2: `replaces_line_id`, the old
 * line left alone), so the push carries the menu's price and raises no `price_changed`. Two
 * unsent lines that become the very same dish join into one (#2078's rule: the older row keeps
 * its place). One notice per dish says it ("Cerveza Corona ahora cuesta $55.00. Se actualizaron
 * 2 líneas sin enviar.").
 *
 * #2135 (waiter loop r125, same cause): a renamed dish likewise gives its unsent lines the menu's
 * name and short name now (no notice: the line shows it); a sent line keeps the name it went to
 * the kitchen with.
 *
 * Only the lines this tablet made are repriced here, under the name of the person who rang each
 * one: another tablet's lines are that tablet's to reprice from its own menu (this one may not
 * have the change yet), and its people's PINs were typed there (contract 5.7). Lines left as they
 * are: a manager's approved price, a discount (its proof is for that line's id), a line whose new
 * version would change what a paid check charges, and a change the order refuses (an open price
 * now under the dish's floor). An open price keeps the price the waiter typed. Two lines join
 * only when the same person rang both.
 */

/** What changed, per dish: its menu name and new price, and how many unsent lines took it. */
export interface PriceChange {
  menuItemId: string;
  name: string;
  price: Centavos;
  lines: number;
}

export interface Repriced {
  order: Order;
  changes: PriceChange[];
  /** Each repriced or joined line's id, to the id of the line that counts for it now. */
  moved: ReadonlyMap<string, string>;
}

/**
 * The input a new version of `line` is made from: the dish as this tablet's menu has it now, with
 * the line's options, note, allergy, seat and quantity (`qty` overrides a whole count). Null: the
 * dish is not on this tablet's menu, so the line is left as it is.
 */
export type InputFor = (line: OrderLine, qty?: number) => LineInput | null;

const counts = (line: OrderLine): boolean => line.void == null && line.superseded_by == null;
const whole = (line: OrderLine): boolean =>
  line.sold_by_weight !== true && /^\d+$/.test(String(line.qty));

function unsentHere(line: OrderLine, deviceId: string): boolean {
  return counts(line) && line.sent_at == null && line.device_id === deviceId;
}

/** The unsent lines of this tablet whose price is not the menu's now. */
export function staleLines(order: Order, inputFor: InputFor, deviceId: string): OrderLine[] {
  if (order.status !== 'open') return [];
  return (order.lines ?? []).filter((line) => {
    if (!unsentHere(line, deviceId) || line.discount != null || line.price_approval != null) {
      return false;
    }
    const item = inputFor(line)?.item;
    if (item === undefined) return false;
    // TODO: #2142 compare the options' price deltas and the tax rate with the menu's too.
    // #2135: a renamed dish too (its name and short name): the kitchen and the guest read the
    // menu's name now. An open price keeps the price the waiter typed and only takes the name.
    const renamed =
      item.name !== line.name || (item.short_name ?? null) !== (line.short_name ?? null);
    return renamed || (item.open_price !== true && item.price !== line.price);
  });
}

/**
 * Whether `twin` is the very dish `made` is, so the two may be one line (#2078). Never across
 * the people who rang them: each one's dish stays theirs.
 */
function joins(twin: OrderLine, made: OrderLine, deviceId: string): boolean {
  return (
    twin.id !== made.id &&
    twin.created_by === made.created_by &&
    unsentHere(twin, deviceId) &&
    twin.held !== true &&
    made.held !== true &&
    twin.discount == null &&
    twin.price_approval == null &&
    whole(twin) &&
    whole(made) &&
    sameThing(made, twin) &&
    BigInt(twin.qty) + BigInt(made.qty) <= BigInt(MONEY_LIMITS.maxCount)
  );
}

/** Whether a check that was paid would owe or charge another amount (a paid check never moves). */
function movesPaid(before: Order, after: Order): boolean {
  return before.checks.some(
    (check) =>
      check.status === 'paid' &&
      after.checks.find((each) => each.id === check.id)?.totals.total !== check.totals.total,
  );
}

function settled(moved: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [from] of moved) {
    let to = moved.get(from) ?? from;
    for (let hops = 0; moved.has(to) && hops < moved.size; hops += 1) to = moved.get(to) ?? to;
    out.set(from, to);
  }
  return out;
}

/** The order with this tablet's unsent lines at the menu's price now (see the module comment). */
export function repriceUnsent(
  order: Order,
  inputFor: InputFor,
  deviceId: string,
  now: number,
  /**
   * Whether the unsent line `line` may join `twin`. At an Enviar of some lines only, a line it
   * sends never joins one it leaves behind, and the other way round. Left out: any twin.
   */
  mayJoin: (twin: OrderLine, line: OrderLine) => boolean = () => true,
): Repriced {
  const stale = staleLines(order, inputFor, deviceId);
  if (stale.length === 0) return { order, changes: [], moved: new Map() };
  let current = order;
  const moved = new Map<string, string>();
  const changes = new Map<string, PriceChange>();
  for (const old of stale) {
    const line = (current.lines ?? []).find((each) => each.id === old.id);
    const input = line === undefined ? null : inputFor(line);
    if (line === undefined || input === null || !counts(line)) continue;
    // TODO: #2143 decide whether a draft whose creator's PIN session here expired is skipped.
    const actor: Actor = { by: line.created_by, deviceId, now };
    const had = new Set((current.lines ?? []).map((each) => each.id));
    let next: Order;
    try {
      next = replaceLine(current, line.id, input, actor);
    } catch (error) {
      if (error instanceof PosError) continue;
      throw error;
    }
    const made = (next.lines ?? []).find((each) => !had.has(each.id));
    if (made === undefined || movesPaid(current, next)) continue;
    let landed = made.id;
    const twin = (current.lines ?? []).find(
      (each) => each.id !== line.id && joins(each, made, deviceId) && mayJoin(each, line),
    );
    const both = twin === undefined ? null : inputFor(twin, Number(twin.qty) + Number(made.qty));
    if (twin !== undefined && both !== null) {
      try {
        const joined = removeLine(
          replaceLine(current, twin.id, both, { by: twin.created_by, deviceId, now }),
          line.id,
          actor,
        );
        const kept = (joined.lines ?? []).find((each) => !had.has(each.id));
        if (kept !== undefined && !movesPaid(current, joined)) {
          next = joined;
          landed = kept.id;
          moved.set(twin.id, kept.id);
        }
      } catch (error) {
        if (!(error instanceof PosError)) throw error;
      }
    }
    current = next;
    moved.set(line.id, landed);
    // The notice is for a new price; a new name alone shows on the line itself (#2135).
    if (made.price === line.price) continue;
    const seen = changes.get(input.item.id);
    changes.set(input.item.id, {
      menuItemId: input.item.id,
      name: input.item.name,
      price: made.price,
      lines: (seen?.lines ?? 0) + 1,
    });
  }
  return { order: current, changes: [...changes.values()], moved: settled(moved) };
}
