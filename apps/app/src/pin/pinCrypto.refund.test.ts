import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromBase64 } from '../lib/bytes';
import {
  dishRefundAuthorizationMessage,
  type DishRefundSigned,
  proveDishRefundAuthorization,
  shortDecimal,
} from './pinCrypto';

/**
 * #1689 (proposed, contract v0.165.0): the manager's PIN proof of a dish refund signs its money
 * and dishes (message v4), byte for byte as the server checks it: the shared vectors
 * `packages/api-contracts/vectors/dish_refund_pin.json`, which the Python tests prove are current.
 */
interface Case {
  pin: string;
  proof_key_b64: string;
  staff_id: string;
  device_id: string;
  event_id: string;
  order_id: string;
  cycle: number;
  payment_id: string;
  shift_id: string;
  items: { line_id: string; qty: string }[];
  amount: number;
  tip: number;
  reason_code: string | null;
  whole_bill_id: string | null;
  at_ms: number;
  message: string;
  proof: string;
}

const vectors = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/dish_refund_pin.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

const signed = (c: Case): DishRefundSigned => ({
  orderId: c.order_id,
  cycle: c.cycle,
  paymentId: c.payment_id,
  shiftId: c.shift_id,
  items: c.items,
  amount: c.amount,
  tip: c.tip,
  reasonCode: c.reason_code,
  wholeBillId: c.whole_bill_id,
});

describe('the dish refund proof on the tablet equals the server (dish_refund_pin.json)', () => {
  it('has cases', () => {
    expect(vectors.cases.length).toBeGreaterThan(0);
    // #1851: one of them a part of a whole-bill refund
    expect(vectors.cases.some((c) => c.whole_bill_id !== null)).toBe(true);
  });

  for (const c of vectors.cases) {
    it(`signs the refund's money and dishes for ${c.pin}`, async () => {
      expect(
        dishRefundAuthorizationMessage(c.staff_id, c.device_id, c.event_id, c.at_ms, signed(c)),
      ).toBe(c.message);
      const keys = { proofKey: fromBase64(c.proof_key_b64) };
      expect(
        await proveDishRefundAuthorization(
          keys,
          c.staff_id,
          c.device_id,
          c.event_id,
          c.at_ms,
          signed(c),
        ),
      ).toBe(c.proof);
      expect(keys.proofKey.every((b) => b === 0)).toBe(true); // zeroed when done
    });

    it(`makes another proof for another amount or dish for ${c.pin}`, async () => {
      const more = { ...signed(c), amount: c.amount + 1 };
      const other = { ...signed(c), items: [...c.items, { line_id: c.order_id, qty: '1' }] };
      // #1851: a proof of a refund of its own is no proof of a part of a whole bill, and back
      const whole = { ...signed(c), wholeBillId: c.whole_bill_id === null ? c.order_id : null };
      for (const refund of [more, other, whole]) {
        const keys = { proofKey: fromBase64(c.proof_key_b64) };
        expect(
          await proveDishRefundAuthorization(
            keys,
            c.staff_id,
            c.device_id,
            c.event_id,
            c.at_ms,
            refund,
          ),
        ).not.toBe(c.proof);
      }
    });
  }

  it('signs each quantity in its shortest form', () => {
    expect(['1.000', '0.250', '100', '012.50'].map(shortDecimal)).toEqual([
      '1',
      '0.25',
      '100',
      '12.5',
    ]);
  });

  it('refuses a refund it cannot sign', () => {
    const c = vectors.cases[0];
    if (c === undefined) throw new Error('No refund PIN vectors.');
    const sign = (refund: DishRefundSigned) => () =>
      dishRefundAuthorizationMessage(c.staff_id, c.device_id, c.event_id, c.at_ms, refund);
    expect(sign({ ...signed(c), items: [] })).toThrow();
    expect(sign({ ...signed(c), amount: -1 })).toThrow();
    expect(sign({ ...signed(c), reasonCode: 'No llegó' })).toThrow();
    expect(sign({ ...signed(c), items: [{ line_id: c.order_id, qty: '1e2' }] })).toThrow();
  });
});
