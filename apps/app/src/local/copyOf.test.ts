import type { OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { birthsOf, instantUs } from './copyOf';
import { stableIdSync } from './stableIdSync';

/** #1445: the births a fold's `copy_of` gives, read as the server reads them (`copy_of.py`). */

const BILL = '00000000-0000-4000-8000-0000000000a1';
const VERSION = '00000000-0000-4000-8000-0000000000b1';
const COPY = stableIdSync('line', VERSION, BILL);

const fold = (at: string, born: string, copy = COPY): OrderEvent =>
  ({
    id: 'e1',
    kind: 'merged_in',
    at,
    by: 'w1',
    data: { from_order_id: 'c', copy_of: [{ copy, dish: VERSION, line: VERSION, at: born }] },
  }) as unknown as OrderEvent;

const births = (event: OrderEvent) => birthsOf([event], BILL);

describe('a birth in copy_of (#1445)', () => {
  it('counts with its offset, before or at its fold, in microseconds', () => {
    expect(births(fold('2026-12-23T12:00:00.000Z', '2026-12-23T11:00:00.000Z'))).toEqual(
      new Map([[COPY, Date.parse('2026-12-23T11:00:00.000Z') * 1000]]),
    );
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23T05:00:00-06:00')).size).toBe(1);
    expect(instantUs('2026-12-23T11:00:00.000400Z')).toBe(
      Date.parse('2026-12-23T11:00:00Z') * 1000 + 400,
    );
  });

  it('is none without an offset, as on the server', () => {
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23T11:00:00')).size).toBe(0);
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23')).size).toBe(0);
  });

  it('counts up to the clock tolerance after its own fold (a fast clock), none past it', () => {
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23T12:00:50Z')).size).toBe(1);
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23T12:05:00Z')).size).toBe(1);
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23T12:05:01Z')).size).toBe(0);
  });

  it('is only for a copy whose id is made from its version and the bill (#1565)', () => {
    const other = stableIdSync('line', VERSION, '00000000-0000-4000-8000-0000000000a2');
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23T11:00:00Z', other)).size).toBe(0);
    expect(births(fold('2026-12-23T12:00:00Z', '2026-12-23T11:00:00Z', 'k1')).size).toBe(0);
    const upper = fold('2026-12-23T12:00:00Z', '2026-12-23T11:00:00Z', COPY.toUpperCase());
    expect([...births(upper).keys()]).toEqual([COPY]);
  });
});
