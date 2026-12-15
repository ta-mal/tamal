import type { QrRefundState } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { mergeRead, waitingOn } from './qrRefundStates';

const states = (...pairs: [string, QrRefundState][]): ReadonlyMap<string, QrRefundState> =>
  new Map(pairs);
const read = (...pairs: [string, QrRefundState | null][]) => new Map(pairs);

describe('merging a read of the refunds into what the screen holds (#935)', () => {
  it('takes what the server says for each payment of the order', () => {
    const next = mergeRead(
      states(['a', 'requested']),
      read(['a', 'failed'], ['b', 'refunded']),
      ['a', 'b'],
      new Set(),
    );
    expect(next).toEqual(states(['a', 'failed'], ['b', 'refunded']));
  });

  it('a read that started before an ask does not wipe the ask', () => {
    // The refund of `a` was asked after the read began: the read still says "no refund".
    const next = mergeRead(states(['a', 'requested']), read(['a', null]), ['a'], new Set(['a']));
    expect(next.get('a')).toBe('requested');
    // Even a `failed` of the earlier refund does not hide the new ask.
    const again = mergeRead(
      states(['a', 'requested']),
      read(['a', 'failed']),
      ['a'],
      new Set(['a']),
    );
    expect(again.get('a')).toBe('requested');
  });

  it('keeps what was known for a payment the read could not reach (offline)', () => {
    const next = mergeRead(states(['a', 'requested']), read(), ['a'], new Set());
    expect(next.get('a')).toBe('requested');
  });

  it('forgets a payment that left the order, and a payment with no refund', () => {
    const next = mergeRead(
      states(['a', 'requested'], ['b', 'failed']),
      read(['b', null]),
      ['b'],
      new Set(),
    );
    expect(next.size).toBe(0);
  });

  it('polls only while a payment still on the order is requested', () => {
    const held = states(['a', 'requested'], ['b', 'failed']);
    expect(waitingOn(held, ['a', 'b'])).toBe(true);
    // `a` left the order while requested: nothing is waited on any more.
    expect(waitingOn(held, ['b'])).toBe(false);
    expect(waitingOn(held, [])).toBe(false);
  });
});
