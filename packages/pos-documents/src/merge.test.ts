import { centavos, type Order, type Shift } from '@tamal/api-client';
import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { PosError } from './errors';
import { instantOf } from './instant';
import { canonicalOrder, mergeCashMovement, mergeOrder, mergeShift } from './merge';
import {
  addLine,
  addPayment,
  cancelOrder,
  closeOrder,
  moveLines,
  moveToTable,
  reopenOrder,
  reversePayment,
  sendLines,
  setGuests,
  setLineDiscount,
  setOrderNote,
  splitEqually,
  voidLine,
} from './orders';
import { cashMovement, closeShift, openShift } from './shifts';
import { device, GROUPS, ITEMS, LOCATION, open, SHIFT, STAFF, T0, TABLES } from './testing/sim';

/**
 * The merge rules, one by one, with the answer written out (contract section 5.1). That these
 * are also the server's answers is what `differential.test.ts` checks, on random orders.
 *
 * In every case: the server holds `base`, two devices change their copies without seeing each
 * other, device A's arrives first (it is `server`), and device B merges it into its own.
 */

const [taco, gringa, agua] = ITEMS;
if (!taco || !gringa || !agua) throw new Error('the menu of the tests');
const at = (seconds: number, n: number) => ({ ...device(n).actor, now: T0 + seconds * 1000 });
const A = (seconds: number) => at(seconds, 1);
const B = (seconds: number) => at(seconds, 2);

/** An open order with one gringa on it, as both devices hold it: the same one every time. */
const BASE = addLine(open(device(0)), { item: gringa, groups: GROUPS }, at(1, 0));
const base = (): Order => BASE;
const why = { reasonCode: 'wrong_item', wasPrepared: false };

describe('added and never changed: lines, payments, events', () => {
  it('keeps what both devices added, in the order every document has', () => {
    const server = addLine(base(), { item: agua }, A(20));
    const local = addLine(
      base(),
      { item: taco, groups: GROUPS, options: [{ optionId: GROUPS[0]?.options[0]?.id ?? '' }] },
      B(10),
    );
    const merged = mergeOrder(server, local);
    expect(merged.lines?.map((line) => line.name)).toEqual([
      'Gringa',
      'Taco al pastor',
      'Agua de jamaica',
    ]);
    expect(merged.totals.total).toBe(6500 + 2800 + 3000);
    expect(totalsMatch(merged)).toBe(true);
    // The other way round gives the same order: who is "the server" does not matter.
    expect(mergeOrder(local, server)).toEqual(merged);
    // And merging again changes nothing.
    expect(mergeOrder(merged, local)).toEqual(merged);
    expect(mergeOrder(server, merged)).toEqual(merged);
  });

  it('keeps the events of both trails, by the instant they happened', () => {
    const server = sendLines(base(), undefined, A(30));
    const local = moveToTable(base(), TABLES[1], B(10));
    expect(mergeOrder(server, local).events?.map((event) => event.kind)).toEqual([
      'opened',
      'table_changed',
      'sent',
    ]);
  });

  it("takes the server's version of a line a broken client rewrote", () => {
    const server = base();
    const [line] = server.lines ?? [];
    if (!line) throw new Error('one line');
    const rewritten: Order = { ...server, lines: [{ ...line, qty: '5' as never, name: 'Otro' }] };
    const merged = mergeOrder(server, rewritten);
    expect(merged.lines?.[0]).toMatchObject({ qty: '1', name: 'Gringa' });
    expect(merged.totals.total).toBe(6500);
  });
});

describe('set once: the earliest stands', () => {
  it('keeps the earlier void of a line, and nothing clears it', () => {
    const lineId = base().lines?.[0]?.id ?? '';
    const server = voidLine(base(), lineId, { ...why, reasonCode: 'customer_left' }, A(40));
    const local = voidLine(base(), lineId, why, B(15));
    expect(mergeOrder(server, local).lines?.[0]?.void).toMatchObject({
      at: instantOf(T0 + 15_000),
      reason_code: 'wrong_item',
    });
    // A device that never saw the void cannot undo it.
    expect(mergeOrder(server, base()).lines?.[0]?.void?.reason_code).toBe('customer_left');
    expect(mergeOrder(base(), server).lines?.[0]?.void?.reason_code).toBe('customer_left');
  });

  it('keeps the first time a line was sent, and the earlier reversal of a payment', () => {
    const server = sendLines(base(), undefined, A(50));
    const local = sendLines(base(), undefined, B(20));
    expect(mergeOrder(server, local).lines?.[0]?.sent_at).toBe(instantOf(T0 + 20_000));

    const paid = addPayment(
      base(),
      { shiftId: SHIFT, method: 'card', amount: centavos(6500) },
      at(60, 0),
    );
    const paymentId = paid.payments?.[0]?.id ?? '';
    const reason = { reasonCode: 'wrong_method' };
    const late = reversePayment(paid, paymentId, reason, A(90));
    const early = reversePayment(paid, paymentId, reason, B(70));
    const merged = mergeOrder(late, early);
    expect(merged.payments?.[0]?.reversal?.at).toBe(instantOf(T0 + 70_000));
    expect(merged.totals).toMatchObject({ paid: 0, due: 6500 });
  });

  it('settles two voids of the same instant the same way on every device', () => {
    const lineId = base().lines?.[0]?.id ?? '';
    const one = voidLine(base(), lineId, { ...why, note: 'a' }, A(30));
    const other = voidLine(base(), lineId, { ...why, note: 'b' }, B(30));
    expect(mergeOrder(one, other).lines?.[0]?.void?.note).toBe('a');
    expect(mergeOrder(other, one).lines?.[0]?.void?.note).toBe('a');
  });
});

describe('a clock per fact: the later change wins, fact by fact', () => {
  it('lets one device change the note and the other the table, and keeps both', () => {
    const server = moveToTable(base(), TABLES[2], A(20));
    const local = setOrderNote(setGuests(base(), 6, B(10)), 'cumpleaños', B(30));
    const merged = mergeOrder(server, local);
    expect(merged).toMatchObject({ table_label: 'Terraza ñ', guests: 6, note: 'cumpleaños' });
    expect(merged.changed_at).toMatchObject({
      table: instantOf(T0 + 20_000),
      guests: instantOf(T0 + 10_000),
      note: instantOf(T0 + 30_000),
      channel: null,
    });
  });

  it('takes the value written last when both changed the same fact', () => {
    const server = setOrderNote(base(), 'del servidor', A(40));
    const local = setOrderNote(base(), 'de aquí', B(25));
    expect(mergeOrder(server, local).note).toBe('del servidor');
    expect(mergeOrder(setOrderNote(base(), 'antes', A(5)), local).note).toBe('de aquí');
    // The same clock on both: every device picks the same one (the text that sorts last).
    const tie = setOrderNote(base(), 'zeta', A(25));
    expect(mergeOrder(tie, local).note).toBe('zeta');
    expect(mergeOrder(local, tie).note).toBe('zeta');
  });

  it('treats removing a discount as a change: it wins when it is the later one', () => {
    const lineId = base().lines?.[0]?.id ?? '';
    const off = { kind: 'percent' as const, percent: '10' as never, reasonCode: 'promo' };
    const discounted = setLineDiscount(base(), lineId, off, at(5, 0));
    const removed = setLineDiscount(discounted, lineId, null, B(30));
    expect(mergeOrder(discounted, removed).lines?.[0]?.discount).toBeNull();
    expect(mergeOrder(discounted, removed).totals.total).toBe(6500);
    // And loses to a discount set after it.
    const later = setLineDiscount(discounted, lineId, { ...off, percent: '50' as never }, A(60));
    expect(mergeOrder(later, removed).lines?.[0]?.discount?.percent).toBe('50');
  });
});

describe('the status only moves forward', () => {
  const PAID = addPayment(
    base(),
    { shiftId: SHIFT, method: 'card', amount: centavos(6500) },
    at(5, 0),
  );
  const paid = (): Order => PAID;

  it('keeps an order closed against a device that still has it open', () => {
    const closed = closeOrder(paid(), A(30));
    const stillOpen = addLine(paid(), { item: agua }, B(40));
    const merged = mergeOrder(closed, stillOpen);
    expect(merged).toMatchObject({ status: 'closed', closed_at: instantOf(T0 + 30_000) });
    // The line the other device added is kept, and owed: a person has to settle it.
    expect(merged.lines).toHaveLength(2);
    expect(merged.totals.due).toBe(3000);
  });

  it('lets a sale beat a cancellation, and a reopening beat both', () => {
    const closed = closeOrder(paid(), A(30));
    const reason = { reasonCode: 'customer_left' };
    const cancelled = cancelOrder(base(), reason, B(20));
    expect(mergeOrder(cancelled, closed).status).toBe('closed');
    expect(mergeOrder(closed, cancelled).status).toBe('closed');

    const reopened = reopenOrder(closed, { reasonCode: 'wrong_payment' }, B(50));
    const merged = mergeOrder(closed, reopened);
    expect(merged).toMatchObject({ status: 'open', reopen_count: 1, closed_at: null });
    expect(mergeOrder(reopened, closed)).toEqual(merged);
  });

  it('keeps the earliest closing when two devices closed the same step', () => {
    const merged = mergeOrder(closeOrder(paid(), A(45)), closeOrder(paid(), B(35)));
    expect(merged.closed_at).toBe(instantOf(T0 + 35_000));
  });
});

describe('the split and the checks', () => {
  it('follows the split that was written last, and never drops a check something points at', () => {
    const two = addLine(base(), { item: agua }, at(2, 0));
    const [first, second] = two.lines ?? [];
    if (!first || !second) throw new Error('two lines');
    // A splits by item at 14:00:20; B splits in three equal parts at 14:00:30.
    const byItem = moveLines(two, [second.id], { newCheck: { label: 'Paty' } }, A(20));
    const equal = splitEqually(two, 3, B(30));
    const merged = mergeOrder(byItem, equal);
    expect(merged.split_mode).toBe('equal');
    // The three checks of B's split, then A's check: its line still points at it.
    expect(merged.checks.map((check) => [check.seq, check.in_split, check.label])).toEqual([
      [1, true, null],
      [2, true, null],
      [3, true, null],
      [4, false, 'Paty'],
    ]);
    expect(merged.checks.map((check) => check.equal_part?.parts)).toEqual([4, 4, 4, 4]);
    expect(merged.lines?.[1]?.check_id).toBe(byItem.checks[1]?.id);
    expect(totalsMatch(merged)).toBe(true);
    expect(mergeOrder(equal, byItem)).toEqual(merged);
  });

  it('gives the canonical form of a document: unused checks gone, the rest numbered, amounts computed', () => {
    const split = splitEqually(base(), 3, at(10, 0));
    const [one, two, three] = split.checks;
    if (!one || !two || !three) throw new Error('three checks');
    // A device takes two checks out of the split by hand; nothing points at them.
    const untidy: Order = {
      ...split,
      split_mode: 'none',
      checks: [three, { ...two, in_split: false }, { ...one, in_split: false }].map((check) => ({
        ...check,
        equal_part: null,
      })),
      lines: (split.lines ?? []).map((line) => ({ ...line, check_id: three.id })),
    };
    const tidy = canonicalOrder(untidy);
    expect(tidy.checks.map((check) => [check.id, check.seq, check.in_split])).toEqual([
      [three.id, 3, true],
    ]);
    expect(tidy.checks[0]?.totals.total).toBe(6500);
    expect(canonicalOrder(tidy)).toEqual(tidy);
  });

  it('refuses to merge two different orders, and an order with no check in its split', () => {
    expect(() => mergeOrder(base(), open(device(1)))).toThrow(PosError);
    const broken = { ...base(), checks: [] };
    expect(() => canonicalOrder(broken)).toThrow();
  });
});

describe('flags and shifts', () => {
  it("keeps the server's flags: a device never sets one", () => {
    const server: Order = { ...base(), flags: ['clock_skew', 'unknown_staff'] };
    const local: Order = { ...addLine(base(), { item: agua }, B(10)), flags: ['sync_conflict'] };
    expect(mergeOrder(server, local).flags).toEqual(['clock_skew', 'unknown_staff']);
  });

  it("keeps the earliest of two closes of a shift, and the server's cash movement", () => {
    const shift = openShift({ location: LOCATION, openingFloat: centavos(100000) }, at(0, 0));
    const count = (cash: number) => ({
      countedCash: centavos(cash),
      expectedCash: centavos(100000),
    });
    const early = closeShift(shift, count(99000), A(600));
    const late = closeShift(shift, count(100000), B(900));
    const merged: Shift = mergeShift(late, early);
    expect(merged.status).toBe('closed');
    expect(merged.close).toMatchObject({ counted_cash: 99000, difference: -1000 });
    expect(mergeShift(shift, early).close?.counted_cash).toBe(99000);
    expect(mergeShift(early, shift).close?.counted_cash).toBe(99000);
    expect(merged.updated_at).toBe(instantOf(T0 + 900_000));

    const mine = cashMovement(
      { shiftId: shift.id, kind: 'cash_out', amount: centavos(5000), reasonCode: 'supplies' },
      A(100),
    );
    const theirs = { ...mine, flags: ['shift_closed' as const] };
    expect(mergeCashMovement(theirs, mine)).toBe(theirs);
    expect(STAFF).toContain(mine.created_by);
  });
});
