import type { Order, OrderLine } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { copyOfData, copyState, withCarriedVoids } from './foldCopies';
import type { CopySpec } from './foldIds';
import { instantUs } from './copyOf';
import { absorbedSince, absorbedTableIds } from './joinedTables';
import { carriedTableAllergy } from './tableAllergyDocs';
import {
  type Actor,
  cancelCycle,
  cleanName,
  eventOf,
  instantOf,
  PosError,
  requireOpen,
  saved,
  uuidv7,
} from './orderDocs';

/**
 * Moving an order to another table, handing it to another waiter and joining two orders (#170),
 * as pure functions like `orderDocs.ts`. Contract section 5: the table and the waiter are facts
 * with their own clock (`changed_at`), a new clock is at least 1 ms after the one it replaces,
 * events are only added, and a merge is one action (client rule 17).
 */

/** TM-1830: the table a bill is on, then the tables it had taken in (a chained join). */
function tablesOf(bill: Order): string[] {
  const own = bill.table_id == null ? [] : [bill.table_id];
  return [...new Set([...own, ...absorbedTableIds(bill)])];
}

/** TM-1830: when each of those tables was joined (µs): the bill's own table now, the rest as it had. */
function tableInstants(bill: Order, nowUs: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [table, us] of absorbedSince(bill)) out[table] = us;
  if (bill.table_id != null) out[bill.table_id.toLowerCase()] = nowUs;
  return out;
}

/** A new clock for a fact: the device's time, but never behind the clock it replaces. */
export function later(previous: string | null | undefined, now: number): string {
  const before = previous == null ? Number.NaN : Date.parse(previous);
  return instantOf(Number.isNaN(before) ? now : Math.max(now, before + 1));
}

/**
 * Moves an open order to a table nobody has. Moving it to the table it is on changes nothing.
 * #1693: an order with no table (a bar tab, a take-out that sits down) moves the same way, and
 * becomes a table order: its channel turns "dine_in" with its own clock, so its next kitchen
 * ticket says "Mesa 5" and not "Para llevar". Its `table_changed` says the channel it had
 * (`from_channel`), so "Deshacer" can give it back. Lines, payments, name and waiter stay.
 */
export function moveTable(order: Order, table: { id: string; label: string }, actor: Actor): Order {
  requireOpen(order);
  if (order.table_id === table.id) return order;
  const at = instantOf(actor.now);
  const seated = order.table_id == null;
  // Skeptic review round 1: every move to a table writes "dine_in" with a new channel clock,
  // also when the order already says "dine_in": a tablet that moves a seated tab whose
  // "Deshacer" (back to "takeout") it never saw must not leave it "takeout" on Mesa 6.
  const dineIn = order.channel !== 'dine_in';
  return saved(
    order,
    at,
    {
      table_id: table.id,
      table_label: table.label,
      channel: 'dine_in',
      changed_at: {
        ...order.changed_at,
        table: later(order.changed_at?.table, actor.now),
        channel: later(order.changed_at?.channel, actor.now),
      },
    },
    [
      // An order with no table has no `from_table_*`: what it had is `from_channel`.
      eventOf('table_changed', actor, at, {
        ...(order.table_id == null
          ? {}
          : { from_table_id: order.table_id, from_table_label: order.table_label ?? '' }),
        ...(seated || dineIn ? { from_channel: order.channel } : {}),
        to_table_id: table.id,
        to_table_label: table.label,
      }),
    ],
  );
}

/**
 * #1693: "Deshacer" of a move that seated an order with no table: it leaves the table and gets
 * back the channel it had (its move's `from_channel`). Each fact that changes gets a new clock,
 * so it merges like any move; the `table_changed` goes to no table.
 */
export function leaveTable(order: Order, channel: Order['channel'], actor: Actor): Order {
  requireOpen(order);
  if (order.table_id == null) {
    throw new PosError('not_dine_in', 'an order with no table has no table to leave');
  }
  const at = instantOf(actor.now);
  return saved(
    order,
    at,
    {
      table_id: null,
      table_label: null,
      channel,
      changed_at: {
        ...order.changed_at,
        table: later(order.changed_at?.table, actor.now),
        ...(channel === order.channel
          ? {}
          : { channel: later(order.changed_at?.channel, actor.now) }),
      },
    },
    [
      // No `to_table_*`: it goes to no table, with `to_channel`.
      eventOf('table_changed', actor, at, {
        from_table_id: order.table_id,
        from_table_label: order.table_label ?? '',
        to_channel: channel,
      }),
    ],
  );
}

/**
 * #1134 (ERMO, 2026-12-19): the guests are optional and said later, with one tap. Sets the count
 * (1 to 99) or clears it (null) on an open table order; the guests fact has its own clock and
 * no event (contract section 5). The same count changes nothing.
 */
export function setGuests(order: Order, guests: number | null, actor: Actor): Order {
  requireOpen(order);
  if (order.table_id == null) {
    throw new PosError('not_dine_in', 'an order with no table has no guests to count');
  }
  if (guests !== null && (!Number.isInteger(guests) || guests < 1 || guests > 99)) {
    throw new PosError('bad_guests', 'the guests are a whole number from 1 to 99');
  }
  if ((order.guests ?? null) === guests) return order;
  return saved(order, instantOf(actor.now), {
    guests,
    changed_at: { ...order.changed_at, guests: later(order.changed_at?.guests, actor.now) },
  });
}

/**
 * #1246 (proposed, recommended default): the optional name of an open order with no table
 * ("Ana", "Barra 2"). Blank or null clears it; the name fact has its own clock and no event
 * (contract section 5). The same name changes nothing.
 */
export function setName(order: Order, name: string | null, actor: Actor): Order {
  requireOpen(order);
  if (order.table_id != null) {
    throw new PosError('not_table_less', 'an order with a table has no name: the table is it');
  }
  const clean = cleanName(name);
  if ((order.name ?? null) === clean) return order;
  return saved(order, instantOf(actor.now), {
    name: clean,
    changed_at: { ...order.changed_at, name: later(order.changed_at?.name, actor.now) },
  });
}

/** Hands an open order to another waiter. The same waiter changes nothing. */
export function changeWaiter(order: Order, waiterId: string, actor: Actor): Order {
  requireOpen(order);
  if (order.assigned_to === waiterId) return order;
  const at = instantOf(actor.now);
  return saved(
    order,
    at,
    {
      assigned_to: waiterId,
      changed_at: {
        ...order.changed_at,
        assigned_to: later(order.changed_at?.assigned_to, actor.now),
      },
    },
    [eventOf('waiter_changed', actor, at, { from: order.assigned_to, to: waiterId })],
  );
}

/** The lines of an order that stand: not voided and not replaced by a changed version. */
export const standing = (order: Order): OrderLine[] => (order.lines ?? []).filter(counts);

/** The lines a merge voids that the kitchen already has: each needs `pos.void` (section 5.1 rule 2b). */
export function sentToMove(source: Order): OrderLine[] {
  return standing(source).filter((line) => line.sent_at != null);
}

/**
 * #1096 (proposed): whether the join needs a manager's PIN for the cancel that ends the source,
 * asked the way the server asks (`came_to_nothing`): something was sent from it (any line with a
 * `sent_at`, even one voided since, or a `sent` event) or it has a payment. A person without
 * `pos.void` is asked then; a person with it only when the check was reopened (the server
 * counts a cancel of a reopened check only with a manager's approval).
 */
export function mergeNeedsManager(source: Order, canVoid: boolean): boolean {
  const sentOrPaid =
    (source.payments ?? []).length > 0 ||
    (source.lines ?? []).some((line) => line.sent_at != null) ||
    (source.events ?? []).some((event) => event.kind === 'sent');
  if (!sentOrPaid) return false;
  if (!canVoid) return true;
  return cancelCycle(source) > 0 || (source.events ?? []).some((e) => e.kind === 'reopened');
}

export interface MergeInput {
  /**
   * #1259: the tablet joined two bills of one table by itself (nobody tapped Unir). Both
   * events say so in their `data`, so the audit trail tells the two kinds of join apart.
   */
  automatic?: boolean;
  /** #1259: both bills are of one table, so one party: the guests are the larger count, not the sum. */
  sameParty?: boolean;
  /** Who allowed the voids of the dishes the kitchen has, when the actor may not (a manager's PIN). */
  authorizedBy?: string | null;
  /** That manager's proof for each such line (`void`, the line id, the instant of the merge). */
  proofs?: Readonly<Record<string, string>>;
  /**
   * #1093: the id of the `cancelled` event that ends the source, and that manager's proof for it
   * (`proveEventAuthorization`: its kind, order, cycle and instant: 1 ms after the merge's own). Needed
   * whenever `authorizedBy` is named: the server holds a cancel nobody with `pos.void` approved.
   */
  cancelEventId?: string;
  cancelProof?: string;
  /** The ids of the copies (`mergeCopyIds`), when a proof has to be made for each before the join. */
  copyIds?: Readonly<Record<string, string>>;
  /**
   * #1431: the ids of the join's own events, so two tablets that fold the same bill into the same
   * one write the same facts (added by id, once), not two of each. Unset: new ids.
   */
  eventIds?: { merged_out: string; cancelled: string; merged_in: string };
  /**
   * #1440: the copies by source line id (`copyPlan`), ids made from each dish and the target. A
   * copy whose id the target already holds is not added again: the dish is there, as it is.
   */
  plan?: Readonly<Record<string, CopySpec>>;
  /**
   * Who allows the discounts that go with the copies, when the actor may not discount (a
   * manager's PIN). A discount's proof is bound to its line's id, so each copy needs its own.
   */
  discountsBy?: string | null;
  /** That manager's proof for each copy (the copy's id and the instant of the merge). */
  discountProofs?: Readonly<Record<string, string>>;
  /**
   * #2001: who allows the target's discount on the whole bill to cover the dishes that come in,
   * when the actor may not discount (a manager's PIN): the `merged_in` event's id and that
   * manager's proof for it (`proveEventAuthorization`: its kind, the target, its cycle and the
   * instant of the merge). Needed whenever `discountsBy` is named and the target has one.
   */
  billDiscount?: { by: string; eventId: string; proof: string };
}

/** The dishes of `source` that go over with a discount or courtesy (#850). */
export function discountedToCopy(source: Order): OrderLine[] {
  return standing(source).filter((line) => line.discount != null);
}

/**
 * #2001 (proposed, "unir-con-descuento"): a percentage or a courtesy on the whole of `target`
 * would cover the dishes `source` brings, which it was not given for. An amount off the bill is
 * never more than what was given, and a bill with no dish standing brings nothing. The server
 * asks the same (`tamal_pos_core.joined_discount`).
 */
export function spreadsBillDiscount(source: Order, target: Order): boolean {
  const kind = target.discount?.kind;
  return (kind === 'percent' || kind === 'courtesy') && standing(source).length > 0;
}

/**
 * #2001: whether joining `source` into `target` gives a discount, so a person who may not discount
 * needs a manager's PIN: a dish discount goes with its copy (#850), and a discount on the whole of
 * `target` may cover the dishes that come in (`spreadsBillDiscount`).
 */
export function joinNeedsDiscount(source: Order, target: Order, canDiscount: boolean): boolean {
  return (
    !canDiscount && (discountedToCopy(source).length > 0 || spreadsBillDiscount(source, target))
  );
}

/** The ids the copies will have, by source line id, so a proof can be made for each (#850). */
export function mergeCopyIds(source: Order, nowMs: number): Record<string, string> {
  return Object.fromEntries(standing(source).map((line) => [line.id, uuidv7(nowMs)]));
}

const NOTE_MAX = 500;
/** The note of the order a join ends in: both notes, the target's first. Null when it is unchanged. */
function joinedNote(source: Order, target: Order): string | null {
  const own = (target.note ?? '').trim();
  const other = (source.note ?? '').trim();
  if (other === '' || other === own) return null;
  return own === '' ? other : `${own} / ${other}`;
}

/** Why two orders cannot be joined, or null. Nothing is written when there is a reason. */
export function mergeBlock(source: Order, target: Order): PosError | null {
  if (source.id === target.id) return new PosError('merge_same', 'an order cannot join itself');
  if (source.status !== 'open' || target.status !== 'open') {
    return new PosError('order_not_open', 'only open orders can be joined');
  }
  if (source.location_id !== target.location_id) {
    return new PosError('merge_location', 'orders of two locations cannot be joined');
  }
  // A reversed payment moves no money: only one that stands blocks the join (#1301).
  if ((source.payments ?? []).some((payment) => payment.reversal == null)) {
    return new PosError('merge_paid', `order ${source.folio} has payments: it cannot be joined`);
  }
  // A discount on the whole order would spread to the dishes of the other order, which it was
  // never given for: taking it off first (it leaves a `discount_removed` trail) needs no PIN.
  // The discounts of single dishes go with their copies (`discountedToCopy`). A discount on the
  // whole of the target is not refused: it covers the dishes that come in, which is a discount
  // given at the join (`joinNeedsDiscount`, #2001).
  if (source.discount != null) {
    return new PosError(
      'merge_discounted',
      'take the discount off the whole order before joining it',
    );
  }
  const note = joinedNote(source, target);
  if (note !== null && note.length > NOTE_MAX) {
    return new PosError('merge_note_long', 'the notes of both orders together are too long');
  }
  const byDish = (mode: Order['split_mode']): boolean => mode === 'by_item' || mode === 'by_seat';
  if (byDish(source.split_mode) || byDish(target.split_mode)) {
    return new PosError('merge_split', 'an order split by dish must go back to one check first');
  }
  return null;
}

/**
 * Joins `source` into `target` in one action (contract 5.3 rule 17): the source gets
 * `merged_into_order_id`, its `merged_out` event, a void on every line still on it (not prepared:
 * the dish moved) dated exactly at that event, and then is cancelled a millisecond later (the
 * merge comes first, so the server keeps what the merge moved). The target gets a copy of each
 * dish that counts, with the source line's `sent_at` (the kitchen has it already), and its
 * `merged_in` event at the same instant. Returns both orders, in that order.
 */
export function mergeOrders(
  source: Order,
  target: Order,
  actor: Actor,
  input: MergeInput = {},
): { source: Order; target: Order } {
  const block = mergeBlock(source, target);
  if (block !== null) throw block;
  const authorizedBy = input.authorizedBy ?? null;
  const proofs = input.proofs ?? {};
  const sent = sentToMove(source);
  if (authorizedBy !== null && sent.some((line) => (proofs[line.id] ?? '') === '')) {
    throw new PosError('authorization_needed', 'a manager must allow joining dishes already sent');
  }
  const cancelEventId = input.cancelEventId ?? '';
  const cancelProof = input.cancelProof ?? '';
  if (authorizedBy !== null && (cancelEventId === '' || cancelProof === '')) {
    throw new PosError(
      'authorization_needed',
      'a manager must allow the cancel of the joined check',
    );
  }
  const discountsBy = input.discountsBy ?? null;
  const plan = input.plan ?? {};
  const copyIds = {
    ...input.copyIds,
    ...Object.fromEntries(Object.entries(plan).map(([lineId, spec]) => [lineId, spec.id])),
  };
  const discountProofs = input.discountProofs ?? {};
  if (
    discountsBy !== null &&
    discountedToCopy(source).some((line) => (discountProofs[copyIds[line.id] ?? ''] ?? '') === '')
  ) {
    throw new PosError('authorization_needed', 'a manager must allow the discounts of the dishes');
  }
  // #2001: a manager who allows the join's discounts allows the bill's discount on the dishes
  // that come in too, with a proof bound to the `merged_in` event.
  const spreads = spreadsBillDiscount(source, target);
  const billDiscount = spreads ? (input.billDiscount ?? null) : null;
  if (
    spreads &&
    (discountsBy !== null || input.billDiscount !== undefined) &&
    (billDiscount === null || billDiscount.eventId === '' || billDiscount.proof === '')
  ) {
    throw new PosError(
      'authorization_needed',
      'a manager must allow the discount of the whole bill on the dishes that join it',
    );
  }
  // A copy's id is the key of its discount proof and of its place in the order: two copies with
  // one id, or a copy with the id of a line already there, would overwrite a fact (#929).
  const taken = new Set([...(source.lines ?? []), ...(target.lines ?? [])].map((line) => line.id));
  // #1440: a planned copy the target already holds (another tablet's fold of the same dish) is
  // not added again; two lines of the source planned onto one copy add it once.
  const sourceLines = new Map((source.lines ?? []).map((line) => [line.id, line]));
  const planned: OrderLine[] = [];
  for (const [lineId, spec] of Object.entries(plan)) {
    const line = sourceLines.get(lineId);
    // #1444: a copy of a dish taken off on the source that the target holds is taken off there.
    if (line === undefined || taken.has(spec.id)) continue;
    taken.add(spec.id);
    planned.push(line);
  }
  for (const line of standing(source)) {
    const given = copyIds[line.id];
    if (given === undefined || plan[line.id] !== undefined) continue;
    if (given === '' || taken.has(given)) {
      throw new PosError('merge_copy_ids', 'a copy of a dish must have an id of its own');
    }
    taken.add(given);
  }
  const at = instantOf(actor.now);
  const cancelledAt = instantOf(actor.now + 1);
  const sentIds = new Set(sent.map((line) => line.id));
  const alive = (source.lines ?? []).filter((line) => line.void == null);

  // The target's dishes go on its first check still in the split (an equal split has no
  // dish placement, a single check is the only one).
  const home = [...target.checks]
    .filter((check) => check.in_split !== false)
    .sort((a, b) => a.seq - b.seq)[0];
  if (home === undefined) throw new PosError('not_found', 'the order has no check to join into');

  // #1440: the planned copies (each dish with its earlier versions, oldest first), then the old way.
  // TODO: #1819 a copy gets a new id, so a "Pasar a…" move (and kitchen marks) on the source dish
  // stays on the closed bill: the joined dish shows at its first station again.
  const copied = [...planned, ...standing(source).filter((line) => plan[line.id] === undefined)];
  const copies: OrderLine[] = copied.map((line) => {
    const id = copyIds[line.id] ?? uuidv7(actor.now);
    const spec = plan[line.id];
    const head = spec === undefined || spec.head === line.id;
    return {
      ...line,
      id,
      check_id: home.id,
      // #1618: the checks that shared it are the other bill's; the copy sits on `home` alone.
      share_check_ids: [],
      created_at: at,
      created_by: actor.by,
      device_id: actor.deviceId,
      // The proof of an open price under the floor is for the line it was made for.
      price_approval: null,
      // #1440: a copy of a changed version names the copy of the version before it.
      replaces_line_id: spec?.replaces ?? null,
      superseded_by: null,
      // #1444: a copy of a dish taken off goes taken off and unsent: no kitchen void, no PIN.
      ...copyState(line, spec, actor.by, at),
      // A discount goes with its dish as a new fact of the join: the same kind and value and reason,
      // given by the actor, allowed by the manager whose proof was made for this copy (a proof is
      // bound to the line's id, so the old one would not check). An order-wide one is refused.
      discount:
        line.discount == null || !head || spec?.voided === true
          ? null
          : {
              ...line.discount,
              at,
              by: actor.by,
              authorized_by: discountsBy,
              authorization_proof: discountsBy === null ? null : (discountProofs[id] ?? ''),
            },
      changed_at: {
        check: null,
        discount: line.discount == null || !head || spec?.voided === true ? null : at,
        // #1714: a dish "En espera" stays held on the bill that stays, with the clock of its hold.
        // TODO: #1719 a hold the other tablet taps after this copy was taken is not carried over.
        hold: line.changed_at?.hold ?? null,
      },
    };
  });

  const mergedSource = saved(
    source,
    at,
    {
      merged_into_order_id: target.id,
      lines: (source.lines ?? []).map((line) =>
        line.void != null || !alive.includes(line)
          ? line
          : {
              ...line,
              void: {
                at,
                by: actor.by,
                authorized_by: sentIds.has(line.id) ? authorizedBy : null,
                ...(sentIds.has(line.id) && authorizedBy !== null
                  ? { authorization_proof: proofs[line.id] ?? '' }
                  : {}),
                reason_code: 'merged',
                note: null,
                was_prepared: false,
              },
            },
      ),
      status: 'cancelled',
      cancelled_at: cancelledAt,
    },
    [
      {
        ...eventOf('merged_out', actor, at, {
          into_order_id: target.id,
          ...(input.automatic === true ? { automatic: true } : {}),
        }),
        ...(input.eventIds === undefined ? {} : { id: input.eventIds.merged_out }),
      },
      // #1090: the cycle the merge's cancel ends, or the server holds a merge of sent dishes.
      // #1093: a merge a manager's PIN allowed signs this cancel too (its id, kind, order,
      // cycle and instant), so it counts in any cycle.
      {
        ...eventOf('cancelled', actor, cancelledAt, {
          reason: 'merged',
          into_order_id: target.id,
          cycle: cancelCycle(source),
        }),
        ...(authorizedBy === null
          ? input.eventIds === undefined
            ? {}
            : { id: input.eventIds.cancelled }
          : { id: cancelEventId, authorized_by: authorizedBy, authorization_proof: cancelProof }),
      },
    ],
  );

  // A join of two tables adds the guests of both. The join of two bills of one table (#1259) is
  // the one party that two tablets opened, so it keeps the larger count, never the sum.
  const sumGuests =
    source.guests == null
      ? target.guests
      : input.sameParty === true
        ? Math.max(target.guests ?? 0, source.guests)
        : (target.guests ?? 0) + source.guests;
  const guestsChange = sumGuests !== target.guests;
  const note = joinedNote(source, target);
  // TODO: #1780 carry the marks when only some dishes move to another table.
  const carried = carriedTableAllergy(source, target);
  // #1246: the name of the bill joined away is not lost when the one that stays has none (a name
  // on the order that stays is the other tablet's, and stays). Only orders with no table have one.
  const name = target.table_id == null && target.name == null ? (source.name ?? null) : null;
  const mergedTarget = saved(
    target,
    at,
    {
      lines: [...withCarriedVoids(target.lines ?? [], plan, sourceLines, actor.by, at), ...copies],
      ...(guestsChange || note !== null || name !== null
        ? {
            changed_at: {
              ...target.changed_at,
              ...(guestsChange ? { guests: later(target.changed_at?.guests, actor.now) } : {}),
              ...(note === null ? {} : { note: later(target.changed_at?.note, actor.now) }),
              ...(name === null ? {} : { name: later(target.changed_at?.name, actor.now) }),
            },
          }
        : {}),
      ...(guestsChange ? { guests: sumGuests } : {}),
      ...(note === null ? {} : { note }),
      ...(name === null ? {} : { name }),
    },
    [
      {
        ...eventOf('merged_in', actor, at, {
          from_order_id: source.id,
          line_count: copies.length,
          ...(input.automatic === true ? { automatic: true } : {}),
          // TM-1830: the tables the joined bill held, so every tablet keeps them occupied.
          from_table_ids: tablesOf(source),
          from_table_at_us: tableInstants(source, instantUs(at)),
          ...copyOfData(copied.flatMap((line) => plan[line.id] ?? [])),
          // #2001: the manager's proof signs the cycle of the bill that stays.
          ...(billDiscount === null ? {} : { cycle: cancelCycle(target) }),
        }),
        ...(input.eventIds === undefined ? {} : { id: input.eventIds.merged_in }),
        // #2001: the discount on the whole bill now covers the dishes that came in: the manager
        // whose PIN allowed it signs this event (the server holds the join otherwise).
        ...(billDiscount === null
          ? {}
          : {
              id: billDiscount.eventId,
              authorized_by: billDiscount.by,
              authorization_proof: billDiscount.proof,
            }),
      },
      // #1775: the bill that goes away had a table allergy: the one that stays says it too, so
      // its dishes keep it in the kitchen. Always new ids: an id anyone could work out ahead could be taken first by a forged event
      // and the carried mark dropped. Two tablets folding the same bill write two marks: the
      // reading puts them together; the cook taps "Revisado" once more (the safe side).
      ...carried.map((mark) => ({
        ...eventOf('table_allergy', actor, at, { allergens: mark.allergens }),
        note: mark.note,
      })),
    ],
  );
  return { source: mergedSource, target: mergedTarget };
}
