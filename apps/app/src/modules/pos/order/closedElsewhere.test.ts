import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { addedHereAfterClose } from './closedElsewhere';

const HERE = 'device-here';
const OTHER = 'device-other';

function order(
  lines: { device_id: string; created_at: string; void?: boolean }[],
  closedAt: string | null,
): Order {
  return {
    lines: lines.map((l, i) => ({
      id: `l${i}`,
      device_id: l.device_id,
      created_at: l.created_at,
      void: l.void === true ? { at: l.created_at } : null,
    })),
    events: closedAt === null ? [] : [{ id: 'e1', kind: 'closed', at: closedAt, device_id: OTHER }],
  } as unknown as Order;
}

describe('what this device added after another one closed the order (D32)', () => {
  it('is true for a line made here after the close', () => {
    const o = order(
      [{ device_id: HERE, created_at: '2026-12-22T20:05:00Z' }],
      '2026-12-22T20:00:00Z',
    );
    expect(addedHereAfterClose(o, HERE)).toBe(true);
  });

  it('is false for lines made here before the close, and for another device’s lines', () => {
    const o = order(
      [
        { device_id: HERE, created_at: '2026-12-22T19:55:00Z' },
        { device_id: OTHER, created_at: '2026-12-22T20:05:00Z' },
      ],
      '2026-12-22T20:00:00Z',
    );
    expect(addedHereAfterClose(o, HERE)).toBe(false);
  });

  it('reads times as instants, whatever the offset', () => {
    const o = order(
      [{ device_id: HERE, created_at: '2026-12-22T14:05:00-06:00' }],
      '2026-12-22T20:00:00Z',
    );
    expect(addedHereAfterClose(o, HERE)).toBe(true);
  });

  it('is false with no close event, or when the device is unknown', () => {
    const o = order([{ device_id: HERE, created_at: '2026-12-22T20:05:00Z' }], null);
    expect(addedHereAfterClose(o, HERE)).toBe(false);
    expect(addedHereAfterClose(order([], '2026-12-22T20:00:00Z'), undefined)).toBe(false);
  });
});
