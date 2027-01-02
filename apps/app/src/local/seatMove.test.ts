import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError, sendLines } from './orderDocs';
import { addPayment, reversePayment } from './paymentDocs';
import { moveSeat, seatMoveOf } from './seatMove';
import { splitByItem, splitBySeat } from './splitDocs';

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);
const cash = (checkId: string, amount: number) => ({
  checkId,
  method: 'cash' as const,
  amount,
  tip: 0,
  tendered: amount,
});

/** r159: a gringa on seat 1, a taco on seat 2, and an agua rung on seat 1 that is seat 2's. */
function table() {
  const empty = openOrder(
    { location: LOCATION, folio: 'R-0159', table: { id: id(459), label: '9' } },
    ana(),
  );
  const rung = addLine(
    addLine(addLine(empty, { item: GRINGA, seat: 1 }, ana(1)), { item: PASTOR, seat: 2 }, ana(2)),
    { item: AGUA, seat: 1 },
    ana(3),
  );
  return sendLines(
    rung,
    (rung.lines ?? []).map((l) => l.id),
    null,
    ana(4),
  );
}

const agua = (order: ReturnType<typeof table>) =>
  order.lines?.find((l) => l.name === 'Agua de horchata');
const dues = (order: ReturnType<typeof table>) =>
  [...order.checks].sort((a, b) => a.seq - b.seq).map((check) => check.totals.total);

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'none';
}

describe('moving a dish to another seat (TM-2295)', () => {
  it('moves a sent dish: its seat and clock change, nothing the kitchen or the bill has', () => {
    const order = table();
    const before = agua(order);
    const moved = moveSeat(order, before?.id ?? '', 2, ana(10));
    const after = agua(moved);
    expect(after?.seat).toBe(2);
    expect(after?.changed_at?.seat).toBe(new Date(T + 10).toISOString());
    expect(after?.sent_at).toBe(before?.sent_at);
    expect(after?.round_id).toBe(before?.round_id);
    expect(after?.void ?? null).toBeNull();
    expect(after?.check_id).toBe(before?.check_id);
    expect(moved.totals).toEqual(order.totals);
    expect(moved.events).toEqual(order.events); // no new ticket, void or reprint
  });

  it('moves an unsent dish the same way, with no Cambiar and no new line', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'R-0160', table: { id: id(460), label: '10' } },
      ana(),
    );
    const rung = addLine(empty, { item: AGUA, seat: 1 }, ana(1));
    const line = rung.lines?.[0];
    const moved = moveSeat(rung, line?.id ?? '', 3, ana(5));
    expect(moved.lines).toHaveLength(1);
    expect(moved.lines?.[0]?.id).toBe(line?.id);
    expect(moved.lines?.[0]?.seat).toBe(3);
  });

  it('a second move is 1 ms past the clock it replaces when the tablet clock is behind', () => {
    const order = table();
    const line = agua(order)?.id ?? '';
    const first = moveSeat(order, line, 2, ana(50));
    const second = moveSeat(first, line, 3, ana(20));
    expect(agua(second)?.changed_at?.seat).toBe(new Date(T + 51).toISOString());
  });

  it('refuses the seat it already has, a seat out of range and a closed bill, in words', () => {
    const order = table();
    const line = agua(order)?.id ?? '';
    expect(refusal(() => moveSeat(order, line, 1, ana(10)))).toBe('seat_move_same');
    expect(refusal(() => moveSeat(order, line, 0, ana(10)))).toBe('seat_move_invalid');
    expect(refusal(() => moveSeat(order, 'gone', 2, ana(10)))).toBe('seat_move_line_gone');
  });

  it("in a split by seat the dish goes to its new seat's check, the split as it was", () => {
    const split = splitBySeat(table(), ana(10));
    expect(dues(split)).toEqual([6500 + 3000, 2500]);
    const moved = moveSeat(split, agua(split)?.id ?? '', 2, ana(11));
    expect(moved.split_mode).toBe('by_seat');
    expect(moved.checks.map((c) => [c.id, c.seq])).toEqual(split.checks.map((c) => [c.id, c.seq]));
    expect(moved.changed_at?.split).toBe(split.changed_at?.split);
    expect(dues(moved)).toEqual([6500, 2500 + 3000]);
    expect(totalsMatch(moved)).toBe(true);
    // Only the moved dish changed its check (skeptic round 1: a move never splits again).
    const others = (o: typeof split) =>
      (o.lines ?? []).filter((l) => l.name !== 'Agua de horchata').map((l) => l.check_id);
    expect(others(moved)).toEqual(others(split));
  });

  it('in a split by seat a seat with no check is refused, with or without a payment', () => {
    const split = splitBySeat(table(), ana(10));
    expect(refusal(() => moveSeat(split, agua(split)?.id ?? '', 3, ana(11)))).toBe(
      'seat_move_no_check',
    );
    // A dish moved off the last other seat leaves that seat's check as it was, owing nothing.
    const taco = split.lines?.find((l) => l.name === 'Taco al pastor');
    const moved = moveSeat(split, taco?.id ?? '', 1, ana(12));
    expect(moved.split_mode).toBe('by_seat');
    expect(dues(moved)).toEqual([6500 + 3000 + 2500, 0]);
  });

  it('refuses a dish on a check with a cobro, and a seat whose check has one', () => {
    const split = splitBySeat(table(), ana(10));
    const [one, two] = [...split.checks].sort((a, b) => a.seq - b.seq);
    const paidOne = addPayment(split, cash(one?.id ?? '', 9500), ana(11), SHIFT);
    const plan = seatMoveOf(paidOne, agua(paidOne)?.id ?? '', 2);
    expect(plan.refused).toBe('line_paid');
    expect(refusal(() => moveSeat(paidOne, agua(paidOne)?.id ?? '', 2, ana(12)))).toBe(
      'seat_move_line_paid',
    );
    const paidTwo = addPayment(split, cash(two?.id ?? '', 2500), ana(11), SHIFT);
    expect(refusal(() => moveSeat(paidTwo, agua(paidTwo)?.id ?? '', 2, ana(12)))).toBe(
      'seat_move_check_paid',
    );
  });

  it('after a cobro on another check, a move goes to the check of its new seat', () => {
    const order = table();
    const three = addLine(order, { item: PASTOR, seat: 3 }, ana(5));
    const split = splitBySeat(three, ana(10));
    const [, two, tres] = [...split.checks].sort((a, b) => a.seq - b.seq);
    const paid = addPayment(split, cash(tres?.id ?? '', 2500), ana(11), SHIFT);
    const moved = moveSeat(paid, agua(paid)?.id ?? '', 2, ana(12));
    expect(agua(moved)?.check_id).toBe(two?.id);
    expect(agua(moved)?.changed_at?.check).toBe(agua(moved)?.changed_at?.seat);
    expect(moved.split_mode).toBe('by_seat');
    // A seat with no check once a payment exists: refused, the split stays.
    expect(refusal(() => moveSeat(paid, agua(paid)?.id ?? '', 4, ana(13)))).toBe(
      'seat_move_no_check',
    );
  });

  it('a reversed cobro refuses nothing, but pins the split: the dish goes to a check', () => {
    const split = splitBySeat(table(), ana(10));
    const [one, two] = [...split.checks].sort((a, b) => a.seq - b.seq);
    const paid = addPayment(split, cash(one?.id ?? '', 9500), ana(11), SHIFT);
    const payment = paid.payments?.[0];
    const back = reversePayment(
      paid,
      payment?.id ?? '',
      {
        authorizedBy: id(301),
        authorizationProof: 'proof',
        reasonCode: 'mistake',
        note: null,
      },
      ana(12),
    );
    const moved = moveSeat(back, agua(back)?.id ?? '', 2, ana(13));
    expect(agua(moved)?.check_id).toBe(two?.id);
  });

  it('in a split by dish the dish follows its seat to the check that holds that seat', () => {
    const order = table();
    const [gringa, taco, drink] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [gringa?.id ?? '', 1],
        [taco?.id ?? '', 2],
        [drink?.id ?? '', 1],
      ]),
      ana(10),
    );
    const two = split.checks.find((c) => c.seq === 2);
    const moved = moveSeat(split, drink?.id ?? '', 2, ana(11));
    expect(agua(moved)?.check_id).toBe(two?.id);
    expect(dues(moved)).toEqual([6500, 2500 + 3000]);
    // A seat no check holds: only the seat changes.
    const label = moveSeat(split, drink?.id ?? '', 5, ana(12));
    expect(agua(label)?.check_id).toBe(agua(split)?.check_id);
    expect(agua(label)?.seat).toBe(5);
  });
});
