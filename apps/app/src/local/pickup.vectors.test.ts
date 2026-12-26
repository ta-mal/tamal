import { readFileSync } from 'node:fs';
import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { KITCHEN_LEAD_MINUTES, fireAtMs, heldFromKitchen } from './pickup';

/**
 * #1649: when a take-out for later is held from the kitchen, read as on the server: both suites
 * read the same cases (`packages/pos-core/tests/vectors/pickup.json`, `test_pickup_1649.py`).
 */
interface Case {
  name: string;
  order: {
    channel?: Order['channel'];
    pickup_at: string | null;
    pickup_due_at: string | null;
    events?: string[];
  };
  now: string;
  expect: { held: boolean; fire_at: string | null };
}

const spec = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/pickup.json', import.meta.url),
    'utf8',
  ),
) as { lead_minutes: number; cases: Case[] };

function orderOf(c: Case): Pick<Order, 'channel' | 'pickup_at' | 'pickup_due_at' | 'events'> {
  return {
    channel: c.order.channel ?? 'takeout',
    pickup_at: c.order.pickup_at,
    pickup_due_at: c.order.pickup_due_at,
    events: (c.order.events ?? []).map((kind, n) => ({
      id: `00000000-0000-0000-0000-00000000000${String(n)}`,
      kind: kind as OrderEvent['kind'],
      at: c.now,
      by: '00000000-0000-0000-0000-000000000011',
      device_id: '00000000-0000-0000-0000-000000000020',
    })),
  };
}

describe('a take-out for later reads alike on the server and the tablet (#1649)', () => {
  it('uses the contract lead time', () => {
    expect(KITCHEN_LEAD_MINUTES).toBe(spec.lead_minutes);
  });

  it.each(spec.cases)('$name', (c) => {
    const order = orderOf(c);
    expect(heldFromKitchen(order, Date.parse(c.now))).toBe(c.expect.held);
    expect(fireAtMs(order)).toBe(c.expect.fire_at === null ? null : Date.parse(c.expect.fire_at));
  });
});
