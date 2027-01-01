import type { Order, OrderLine } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { heldAtPay } from './heldPay';

/**
 * #2170: which dishes "En espera" Cobrar and Cuenta ask about. The removal rule itself is
 * `droppableSoldOut` (#1626, its own tests): here it answers what each case needs.
 */
let refused = new Set<string>();
vi.mock('./soldOutDrop', () => ({
  droppableSoldOut: (_order: Order, rows: readonly { key: string }[]) =>
    new Set(rows.map((row) => row.key).filter((key) => !refused.has(key))),
}));

const row = (key: string) => ({ key, line: { id: key } as unknown as OrderLine });
const owing = (...dues: number[]) =>
  ({ checks: dues.map((due) => ({ totals: { due } })) }) as unknown as Order;
const unsent = [row('quesadilla'), row('taco'), row('gringa')];
const held = new Set(['taco', 'gringa']);
const none = new Set<string>();

beforeEach(() => {
  refused = new Set();
});

describe('the dishes "En espera" Cobrar asks about (#2170)', () => {
  it('names every held dish when this payment closes the bill', () => {
    const at = heldAtPay(owing(15500), unsent, held, none, none);
    expect(at.rows.map((r) => r.key)).toEqual(['taco', 'gringa']);
    expect(at.droppable).toBe(true);
  });

  it('a split with another part still owing asks nothing about them (nothing closes)', () => {
    const at = heldAtPay(owing(5500, 10000), unsent, held, none, none);
    expect(at.rows).toEqual([]);
  });

  it('the last part to pay asks, the paid parts owing nothing', () => {
    const at = heldAtPay(owing(0, 10000), unsent, held, none, none);
    expect(at.rows.map((r) => r.key)).toEqual(['taco', 'gringa']);
  });

  it("a held dish that ran out is the sold-out question's, not this one's", () => {
    const at = heldAtPay(owing(15500), unsent, held, new Set(['gringa']), new Set(['gringa']));
    expect(at.rows.map((r) => r.key)).toEqual(['taco']);
  });

  it('one a payment will not let come off is still named, and nothing is offered to take off', () => {
    refused = new Set(['gringa']);
    const at = heldAtPay(owing(15500), unsent, held, none, none);
    expect(at.rows.map((r) => r.key)).toEqual(['taco', 'gringa']);
    expect(at.droppable).toBe(false);
  });
});
