import type { Order, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { afterClose, strayPayments } from './shiftLists';

/** #966: a time the tablet cannot read lists its row, it never drops it. */
const asShift = (value: unknown): Shift => value as Shift;
const asOrder = (value: unknown): Order => value as Order;

const closedShift = asShift({
  id: 's1',
  location_id: 'loc',
  business_date: '2026-12-01',
  opened_at: '2026-12-01T14:00:00-06:00',
  close: { at: '2026-12-01T20:00:00-06:00' },
});

describe('a time that cannot be read', () => {
  it('lists the change after the close instead of dropping it', () => {
    const order = asOrder({
      id: 'o1',
      folio: 'A-1',
      events: [{ kind: 'cancelled', at: 'not a time' }],
      lines: [],
      payments: [],
    });
    const rows = afterClose(closedShift, [order], [order], new Map(), [], new Set());
    expect(rows.map((r) => r.kind)).toEqual(['cancelled']);
  });

  it('lists every change when the close itself cannot be read', () => {
    const order = asOrder({
      id: 'o1',
      folio: 'A-1',
      events: [{ kind: 'reopened', at: '2026-12-01T10:00:00-06:00' }],
      lines: [],
      payments: [],
    });
    const shift = asShift({ ...closedShift, close: { at: 'broken' } });
    const rows = afterClose(shift, [order], [order], new Map(), [], new Set());
    expect(rows.map((r) => r.kind)).toEqual(['reopened']);
  });

  it('still lists a stray payment whose time cannot be read', () => {
    const order = asOrder({
      id: 'o1',
      folio: 'A-1',
      location_id: 'loc',
      business_date: '2026-12-01',
      payments: [
        {
          id: 'p1',
          method: 'cash',
          amount: 100,
          tip: 0,
          shift_id: 'gone',
          created_at: 'x',
        },
      ],
    });
    const { all } = strayPayments(closedShift, [order], new Map());
    expect(all.map((s) => s.payment_id)).toEqual(['p1']);
  });
});
