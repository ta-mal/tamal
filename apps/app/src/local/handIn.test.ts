import { type CashMovement, centavos, type Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, shiftOf, T0 } from './fixtures.testing';
import { COVERS_MAX, receivedFrom, tableCash } from './handIn';
import { handInReceipts } from './shiftDocs';

/**
 * #1475, #1485 (proposed, recommended default): a receipt of a waiter's cash names the payments it
 * covers, and a reversal the device it was made on. The server's `tamal_pos_core.table_cash`; the
 * shared corte vectors prove both sides agree on the corte.
 */
const SHIFT = shiftOf(1); // the cashier's tablet
const TABLET = SHIFT.device_id;
const PHONE = id(901);
const PEDRO = id(302);

/** `back`: reversed on that device (null: a reversal from before v0.93.0); left out: live. */
function paid(n: number, amount: number, back?: string | null): Payment {
  return {
    id: id(600 + n),
    check_id: id(500),
    shift_id: SHIFT.id,
    method: 'cash',
    amount: centavos(amount),
    tip: centavos(0),
    at_table: true,
    created_at: T0,
    created_by: PEDRO,
    device_id: PHONE,
    reversal:
      back === undefined
        ? null
        : { at: T0, by: id(300), reason_code: 'charged_wrong', note: null, device_id: back },
  };
}

function receipt(n: number, amount: number, covers: string[] | null): CashMovement {
  return {
    id: id(700 + n),
    shift_id: SHIFT.id,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: PEDRO,
    ...(covers === null ? {} : { covers_payment_ids: covers }),
    created_at: T0,
    created_by: id(300),
    device_id: TABLET,
  };
}

const pending = (cash: ReturnType<typeof tableCash>): number => cash.hands[0]?.pending ?? 0;

describe('a waiter’s cash received in another open shift (#1511)', () => {
  const OTHER = id(2);
  const away = (n: number, amount: number, covers: string[]): CashMovement => ({
    ...receipt(n, amount, covers),
    shift_id: OTHER,
    from_shift_id: SHIFT.id,
  });

  it('what it covers is hers no more here, and it is no money of this drawer', () => {
    const cash = tableCash(SHIFT, [paid(1, 10000), paid(2, 5000)], [], [away(1, 10000, [id(601)])]);
    expect(pending(cash)).toBe(5000);
    expect(cash.takenBack).toBe(0);
  });

  it('one the server flagged as not a cashier’s receives nothing here', () => {
    const held = { ...away(1, 10000, [id(601)]), flags: ['permission_missing' as const] };
    expect(pending(tableCash(SHIFT, [paid(1, 10000)], [], [held]))).toBe(10000);
  });

  it('a correction that lowers it leaves the rest hers; it makes up an own receipt’s shortfall', () => {
    const got = away(1, 10000, [id(601)]);
    const fix: CashMovement = {
      id: id(702),
      shift_id: OTHER,
      kind: 'correction',
      amount: centavos(-3000),
      reason_code: 'counted_wrong',
      corrects_id: got.id,
      created_at: T0,
      created_by: id(300),
      device_id: TABLET,
    };
    expect(pending(tableCash(SHIFT, [paid(1, 10000)], [], [got, fix]))).toBe(3000);
    // this shift's own receipt fell 30.00 short; another drawer receives the 30.00, naming none
    const own = receipt(3, 7000, [id(601)]);
    expect(pending(tableCash(SHIFT, [paid(1, 10000)], [], [own, away(4, 3000, [])]))).toBe(0);
    // and the other way round: this shift's cashier receives what the other drawer fell short of
    const rest = receipt(5, 3000, []);
    const both = tableCash(SHIFT, [paid(1, 10000)], [], [got, fix, rest]);
    expect([pending(both), both.takenBack]).toEqual([0, 0]);
    // but not one that names a payment stored as drawer cash: taken back, still hers
    const drawer = receipt(6, 3000, [id(699)]);
    const naming = tableCash(SHIFT, [paid(1, 10000)], [], [got, fix, drawer]);
    expect([pending(naming), naming.takenBack]).toEqual([3000, -3000]);
  });

  it('#1524: a correction the server flagged as not a manager’s changes nothing here', () => {
    const got = away(1, 10000, [id(601)]);
    const lowered: CashMovement = {
      id: id(702),
      shift_id: OTHER,
      kind: 'correction',
      amount: centavos(-3000),
      reason_code: 'counted_wrong',
      corrects_id: got.id,
      created_at: T0,
      created_by: id(300),
      device_id: TABLET,
      flags: ['permission_missing'],
    };
    expect(pending(tableCash(SHIFT, [paid(1, 10000)], [], [got, lowered]))).toBe(0);
  });
});

describe('a waiter’s cash with a refund (#1475, #1485)', () => {
  it('a refund after a covering receipt comes out of the drawer; a newer payment stays hers', () => {
    // Pedro takes 100.00, the cashier receives it naming it, Pedro takes 50.00, the 100.00 is refunded
    const cash = tableCash(
      SHIFT,
      [paid(2, 5000)],
      [paid(1, 10000, TABLET)],
      [receipt(1, 10000, [id(601)])],
    );
    expect(pending(cash)).toBe(5000);
    expect(cash.takenBack).toBe(-10000); // +100.00 received, -100.00 refunded: the float
  });

  it('a reversal on the register before Recibir went back from her hand (#1824)', () => {
    const cash = tableCash(SHIFT, [], [paid(1, 10000, TABLET)], []);
    expect(pending(cash)).toBe(0);
    expect(cash.takenBack).toBe(0);
    expect(cash.hands[0]?.uncovered).toEqual([]);
    expect(cash.hands[0]?.reverted).toBe(0);
  });

  it('a reversal after Recibir is the drawer’s to give back, and says so (#1824)', () => {
    const later = new Date(Date.parse(T0) + 60_000).toISOString();
    const undo = {
      at: later,
      by: id(300),
      reason_code: 'charged_wrong',
      note: null,
      device_id: PHONE,
    };
    const back: Payment = { ...paid(1, 10000), reversal: undo };
    const cash = tableCash(SHIFT, [], [back], [receipt(1, 10000, [id(601)])]);
    expect(pending(cash)).toBe(0);
    expect(cash.takenBack).toBe(-10000);
    expect(cash.hands[0]?.reverted).toBe(10000);
  });

  it('a receipt made at or after the reversal gives nothing back (#1824, review round 3)', () => {
    // it names the reversed payment, but the cash it took in was not that payment's
    const cash = tableCash(SHIFT, [], [paid(1, 10000, PHONE)], [receipt(1, 10000, [id(601)])]);
    expect(cash.hands[0]?.reverted).toBe(0);
  });

  it('her cash she undoes herself on the register never left her hand', () => {
    const taken = paid(1, 10000);
    const undo = { at: T0, by: PEDRO, reason_code: 'undo_charge', note: null, device_id: TABLET };
    const cash = tableCash(SHIFT, [], [{ ...taken, device_id: TABLET, reversal: undo }], []);
    expect(pending(cash)).toBe(0);
    expect(cash.takenBack).toBe(0);
  });

  it('a payment that claims the register’s device moves nothing (#1824)', () => {
    const claims = { ...paid(1, 10000, TABLET), device_id: TABLET };
    const cash = tableCash(SHIFT, [], [claims], []);
    expect(pending(cash)).toBe(0);
    expect(cash.takenBack).toBe(0);
  });

  it('a receipt worth more than what it covers is taken back (#1449)', () => {
    const plain = { ...paid(1, 10000), at_table: false };
    const cash = tableCash(SHIFT, [plain], [], [receipt(1, 10000, [id(601)])]);
    expect(pending(cash)).toBe(0);
    expect(cash.takenBack).toBe(-10000);
  });

  it('a refund on her phone, or from before v0.93.0, she paid herself', () => {
    for (const device of [PHONE, null]) {
      const cash = tableCash(SHIFT, [], [paid(1, 10000, device)], []);
      expect(pending(cash)).toBe(0);
      expect(cash.takenBack).toBe(0);
    }
  });

  it('a receipt from before v0.93.0 is counted by its amount, as #1449 did', () => {
    const cash = tableCash(SHIFT, [], [paid(1, 10000, null)], [receipt(1, 10000, null)]);
    expect(pending(cash)).toBe(0);
    expect(cash.takenBack).toBe(-10000);
    expect(cash.hands[0]?.legacy).toBe(true);
  });
});

describe('the receipts of a Recibir (#1475)', () => {
  const actor = { by: id(300), deviceId: TABLET, now: Date.parse(T0) };
  const hand = {
    staffId: PEDRO,
    collected: centavos(15000),
    received: centavos(0),
    pending: centavos(15000),
    uncovered: [
      { id: id(601), amount: centavos(10000) },
      { id: id(602), amount: centavos(5000) },
    ],
    legacy: false,
    elsewhere: centavos(0),
    openPayments: [
      { id: id(601), amount: centavos(10000) },
      { id: id(602), amount: centavos(5000) },
    ],
    short: centavos(0),
    spare: centavos(0),
    reverted: centavos(0),
    usd: { amount: 0, tendered: 0 },
  };

  it('one cash-in for all she owes, naming the payments it covers', () => {
    const [one, ...more] = handInReceipts(SHIFT.id, hand, actor);
    expect(more).toEqual([]);
    expect(one).toMatchObject({
      kind: 'cash_in',
      amount: 15000,
      from_staff_id: PEDRO,
      covers_payment_ids: [id(601), id(602)],
    });
  });

  it('after a receipt that names none, it names none either', () => {
    const [one] = handInReceipts(SHIFT.id, { ...hand, legacy: true }, actor);
    expect(one.covers_payment_ids).toBeUndefined();
    expect(one.amount).toBe(15000);
  });

  it('what an earlier receipt fell short of is received naming no new payment', () => {
    const [one] = handInReceipts(
      SHIFT.id,
      { ...hand, pending: centavos(3000), uncovered: [] },
      actor,
    );
    expect(one).toMatchObject({ amount: 3000, covers_payment_ids: [] });
  });

  it('past the most one receipt names, several, each worth its payments, adding up', () => {
    const many = Array.from({ length: COVERS_MAX + 1 }, (_, i) => ({
      id: id(10000 + i),
      amount: centavos(100),
    }));
    const total = centavos(100 * many.length + 700); // 7.00 an earlier receipt fell short of
    const out = handInReceipts(SHIFT.id, { ...hand, pending: total, uncovered: many }, actor);
    expect(out.map((m) => m.covers_payment_ids?.length)).toEqual([COVERS_MAX, 1]);
    expect(out.map((m) => m.amount)).toEqual([100 * COVERS_MAX, 100 + 700]);
  });
});

describe('a receipt of what a closed shift left (#1487)', () => {
  it('is plain cash in for the open shift, never a receipt of her cash at its tables', () => {
    const late: CashMovement = { ...receipt(1, 13000, null), from_shift_id: id(1999) };
    const cash = tableCash(SHIFT, [paid(1, 5000)], [], [late]);
    expect(cash.hands).toMatchObject([{ staffId: PEDRO, received: 0, pending: 5000 }]);
    expect(cash.takenBack).toBe(0);
    expect(receivedFrom(SHIFT.id, [late]).size).toBe(0);
  });
});
