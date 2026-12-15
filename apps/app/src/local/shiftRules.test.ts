import type { Payment, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { instantMs, isCounted, readMs } from './shiftRules';

/** #989: how the tablet reads a time, as the server (pydantic) does. */
describe('instantMs', () => {
  it('keeps the microseconds and cuts the digits after them, as the server does', () => {
    const cut = instantMs('2026-12-01T14:00:00.123456-06:00');
    expect(instantMs('2026-12-01T14:00:00.1234569-06:00')).toBe(cut);
    expect(instantMs('2026-12-01T14:00:00.123456789012-06:00')).toBe(cut);
    expect(cut - instantMs('2026-12-01T14:00:00.123-06:00')).toBeCloseTo(0.456, 3);
  });

  it('tells two times a microsecond apart up to the last instant a push may carry (2200)', () => {
    const a = instantMs('2199-12-31T23:59:59.999998Z');
    const b = instantMs('2199-12-31T23:59:59.999999Z');
    expect(b).toBeGreaterThan(a);
  });

  it('is NaN for a text that is no time, and readMs says "late" or the given value', () => {
    expect(Number.isNaN(instantMs('broken'))).toBe(true);
    expect(readMs('broken')).toBe(Infinity);
    expect(readMs('broken', -Infinity)).toBe(-Infinity);
  });
});

const asShift = (value: unknown): Shift => value as Shift;
const asPay = (value: unknown): Payment => value as Payment;

describe('a refund time that cannot be read', () => {
  it('is late: a payment taken before the close stays in the counted cash, as its listed refund', () => {
    const shift = asShift({
      id: 's1',
      location_id: 'loc',
      device_id: 'd1',
      business_date: '2026-12-01',
      opened_at: '2026-12-01T14:00:00-06:00',
      close: { at: '2026-12-01T20:00:00-06:00' },
    });
    const pay = asPay({
      id: 'p1',
      shift_id: 's1',
      created_at: '2026-12-01T15:00:00-06:00',
      reversal: { at: 'broken' },
    });
    expect(isCounted(shift, pay, new Map([['s1', shift]]), [])).toBe(true);
  });
});
