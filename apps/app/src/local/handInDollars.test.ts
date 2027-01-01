import {
  type CashMovement,
  centavos,
  type Order,
  type Payment,
  type Shift,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { usdMoves } from './dollars';
import { id, shiftOf, T0 } from './fixtures.testing';
import { tableCash } from './handIn';
import { handInMoves, leftUsd, NO_USD } from './handInDollars';
import { handInReceipts } from './shiftDocs';

/**
 * TM-2105 (skeptic round 2): a waiter who took dollars at the table hands in the dollars, not
 * their peso worth, and gets back the change she gave from her pocket. Ana takes US$20.00 at
 * 17.25 ($345.00) for a $260.00 bill and gives $85.00: she hands US$20.00 and receives $85.00.
 * The receipt the cashier records stays $260.00 (what `dollars.py` `_covered_here` needs to bring
 * the dollars), and the drawer's pesos, +$260.00 − $345.00, are the −$85.00 she got back.
 */
const SHIFT = shiftOf(1);
const ANA = id(303);

function paid(n: number, amount: number, usd?: { amount: number; rate: string; tendered: number }) {
  return {
    id: id(600 + n),
    check_id: id(500),
    shift_id: SHIFT.id,
    method: 'cash',
    amount: centavos(amount),
    tip: centavos(0),
    at_table: true,
    created_at: T0,
    created_by: ANA,
    device_id: id(901),
    reversal: null,
    ...(usd === undefined
      ? {}
      : {
          usd: { amount: usd.amount, rate: usd.rate },
          tendered: centavos(usd.tendered),
          change: centavos(usd.tendered - amount),
        }),
  } as Payment;
}

const DOLLARS = paid(1, 26000, { amount: 2000, rate: '17.25', tendered: 34500 });

function receipt(amount: number, covers: string[]): CashMovement {
  return {
    id: id(701),
    shift_id: SHIFT.id,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA,
    covers_payment_ids: covers,
    created_at: T0,
    created_by: id(300),
    device_id: SHIFT.device_id,
  };
}

describe('a waiter’s dollars to hand in', () => {
  it('her pending cash names the dollars and what they were worth when taken', () => {
    const [hand] = tableCash(SHIFT, [DOLLARS, paid(2, 10000)], [], []).hands;
    expect(hand?.pending).toBe(36000);
    expect(hand?.usd).toEqual({ amount: 2000, tendered: 34500 });
  });

  it('a receipt that took them leaves none to hand in', () => {
    const [hand] = tableCash(SHIFT, [DOLLARS], [], [receipt(26000, [DOLLARS.id])]).hands;
    expect(hand?.usd).toEqual(NO_USD);
  });

  it('she hands US$20.00 and receives $85.00; with a $100.00 peso sale she hands $15.00 too', () => {
    expect(handInMoves(26000, { amount: 2000, tendered: 34500 })).toEqual({
      usd: 2000,
      pesos: -8500,
    });
    expect(handInMoves(36000, { amount: 2000, tendered: 34500 })).toEqual({
      usd: 2000,
      pesos: 1500,
    });
    expect(handInMoves(34500, { amount: 2000, tendered: 34500 })).toEqual({ usd: 2000, pesos: 0 });
    expect(handInMoves(26000, NO_USD)).toBeNull();
  });

  it('the "Recibir" receipt stays her pesos, so the drawer holds the dollars and −$85.00 (Cuadra)', () => {
    const [hand] = tableCash(SHIFT, [DOLLARS], [], []).hands;
    if (hand === undefined) throw new Error('no hand-in');
    const receipts = handInReceipts(SHIFT.id, hand, {
      by: id(300),
      deviceId: SHIFT.device_id,
      now: Date.parse(T0),
    });
    expect(receipts.map((r) => r.amount)).toEqual([26000]);
    const order = { id: id(500), payments: [DOLLARS] } as unknown as Order;
    const moves = usdMoves(SHIFT.id, null, [DOLLARS], [order], receipts);
    // with the receipt's +$260.00: −$85.00, what the cashier gave back; US$20.00 in the drawer
    expect({ pesos: moves.pesos + 26000, usd: moves.usd }).toEqual({ pesos: -8500, usd: 2000 });
  });

  it('dollars a closed corte left with her are read from its listed payments', () => {
    const closed = {
      ...SHIFT,
      status: 'closed',
      close: {
        hand_ins_left: [
          {
            staff_id: ANA,
            amount: centavos(36000),
            payments: [
              { payment_id: DOLLARS.id, amount: centavos(26000) },
              { payment_id: id(602), amount: centavos(10000) },
            ],
          },
        ],
      },
    } as unknown as Shift;
    const payments = new Map([DOLLARS, paid(2, 10000)].map((p) => [p.id, p]));
    expect(leftUsd(closed, ANA, payments)).toEqual({ amount: 2000, tendered: 34500 });
    expect(leftUsd(closed, id(304), payments)).toEqual(NO_USD);
    // TODO: #2130 a payment this tablet no longer holds says no dollars (the close lists none)
    expect(leftUsd(closed, ANA, new Map())).toEqual(NO_USD);
  });
});
