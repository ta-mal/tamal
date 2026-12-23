import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { Floor } from '../../../local/queries';
import { addedHereAfterClose, otherBillTarget } from './closedElsewhere';

const floorWith = (id: string, label: string): Floor =>
  ({ areas: [{ tables: [{ table: { id, label } }] }] }) as unknown as Floor;

describe('the check "Abrir otra cuenta" opens (D32)', () => {
  it('names the table the order is on now, not the one the screen opened with', () => {
    const o = { table_id: 't2' } as unknown as Order;
    const target = { orderId: 'o1', tableId: 't1', tableLabel: 'Vieja' };
    expect(otherBillTarget(o, floorWith('t2', 'Nueva'), target)).toEqual({
      orderId: null,
      tableId: 't2',
      tableLabel: 'Nueva',
    });
  });

  it('uses the screen’s label when the floor is not known and the table is the same', () => {
    const o = { table_id: 't1' } as unknown as Order;
    expect(otherBillTarget(o, null, { orderId: 'o1', tableId: 't1', tableLabel: '4' })).toEqual({
      orderId: null,
      tableId: 't1',
      tableLabel: '4',
    });
  });

  it('is null for an order with no table, or a table nobody can name', () => {
    expect(
      otherBillTarget({ table_id: null } as unknown as Order, null, {
        orderId: 'o',
        tableId: null,
      }),
    ).toBeNull();
    expect(
      otherBillTarget({ table_id: 't2' } as unknown as Order, null, {
        orderId: 'o',
        tableId: 't1',
        tableLabel: 'Vieja',
      }),
    ).toBeNull();
  });
});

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
