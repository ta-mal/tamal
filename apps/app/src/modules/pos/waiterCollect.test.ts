import { describe, expect, it } from 'vitest';
import { withWaiterCollect } from './waiterCollect';

describe('"Los meseros pueden cobrar" (#1250)', () => {
  it('gives a waiter pos.pay, and only that, when the location lets waiters collect', () => {
    expect(withWaiterCollect(['pos.sell', 'catalog.read'], 'waiter', true)).toEqual([
      'pos.sell',
      'catalog.read',
      'pos.pay',
    ]);
  });

  it('changes nothing while the setting is off', () => {
    const held = ['pos.sell', 'catalog.read'] as const;
    expect(withWaiterCollect(held, 'waiter', false)).toBe(held);
  });

  it('changes nothing for any other role', () => {
    const held = ['pos.sell', 'pos.pay'] as const;
    for (const role of ['cashier', 'manager', 'owner', 'kitchen'] as const) {
      expect(withWaiterCollect(held, role, true)).toBe(held);
    }
  });

  it('does not add pos.pay twice, and never grants a void, a discount or a shift', () => {
    const got = withWaiterCollect(['pos.sell', 'pos.pay'], 'waiter', true);
    expect(got.filter((p) => p === 'pos.pay')).toHaveLength(1);
    expect(withWaiterCollect(['pos.sell'], 'waiter', true)).not.toContain('pos.void');
    expect(withWaiterCollect(['pos.sell'], 'waiter', true)).not.toContain('pos.shift');
    expect(withWaiterCollect(['pos.sell'], 'waiter', true)).not.toContain('pos.discount');
  });
});
