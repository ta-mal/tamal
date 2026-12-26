import type { Order, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { mayDropSoldOut } from './soldOutDrop';

/**
 * #1626 (skeptic round 4): a sold-out dish nobody sent comes off before Cobrar only when no check
 * it bears on took a payment; otherwise the removal cannot save and the cashier would be stuck.
 */

const check = (id: string, paid: number, inSplit = true) =>
  ({ id, in_split: inSplit, totals: { paid } }) as unknown as Order['checks'][number];
const line = (over: Partial<OrderLine> = {}) =>
  ({ id: 'l1', check_id: 'c1', seat: null, share_check_ids: [], ...over }) as OrderLine;
const order = (checks: Order['checks'], split_mode?: Order['split_mode']) =>
  ({ checks, split_mode }) as unknown as Order;

describe('mayDropSoldOut', () => {
  it('drops a dish whose check took nothing', () => {
    expect(mayDropSoldOut(order([check('c1', 0)]), line())).toBe(true);
  });

  it('keeps a dish whose own check took a payment', () => {
    expect(mayDropSoldOut(order([check('c1', 4500), check('c2', 0)]), line())).toBe(false);
  });

  it('drops a dish of an unpaid check while another check is paid', () => {
    const o = order([check('c1', 4500), check('c2', 0)], 'by_item');
    expect(mayDropSoldOut(o, line({ check_id: 'c2' }))).toBe(true);
  });

  it('keeps a dish shared with a paid check', () => {
    const o = order([check('c1', 4500), check('c2', 0)], 'by_item');
    expect(mayDropSoldOut(o, line({ check_id: 'c2', share_check_ids: ['c1', 'c2'] }))).toBe(false);
  });

  it('keeps any dish of an equal split once a part is paid', () => {
    const o = order([check('c1', 4500), check('c2', 0)], 'equal');
    expect(mayDropSoldOut(o, line({ check_id: 'c2' }))).toBe(false);
  });

  it('keeps a dish with no seat in a split by seat once a seat paid', () => {
    const o = order([check('c1', 4500), check('c2', 0)], 'by_seat');
    expect(mayDropSoldOut(o, line({ check_id: 'c2', seat: null }))).toBe(false);
    expect(mayDropSoldOut(o, line({ check_id: 'c2', seat: 2 }))).toBe(true);
  });

  it('ignores a paid check left out of the split', () => {
    const o = order([check('c1', 4500, false), check('c2', 0)], 'equal');
    expect(mayDropSoldOut(o, line({ check_id: 'c2' }))).toBe(true);
  });
});
