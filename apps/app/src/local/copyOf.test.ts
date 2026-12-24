import type { OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { birthsOf } from './copyOf';

/** #1445: the births a fold's `copy_of` gives, read as the server reads them (`copy_of.py`). */

const fold = (at: string, born: string): OrderEvent =>
  ({
    id: 'e1',
    kind: 'merged_in',
    at,
    by: 'w1',
    data: { from_order_id: 'c', copy_of: [{ copy: 'k1', dish: 'd1', line: 'v1', at: born }] },
  }) as unknown as OrderEvent;

describe('a birth in copy_of (#1445)', () => {
  it('counts with its offset, before or at its fold', () => {
    expect(birthsOf([fold('2026-12-23T12:00:00.000Z', '2026-12-23T11:00:00.000Z')])).toEqual(
      new Map([['k1', Date.parse('2026-12-23T11:00:00.000Z')]]),
    );
    expect(birthsOf([fold('2026-12-23T12:00:00Z', '2026-12-23T05:00:00-06:00')]).size).toBe(1);
  });

  it('is none without an offset, as on the server', () => {
    expect(birthsOf([fold('2026-12-23T12:00:00Z', '2026-12-23T11:00:00')]).size).toBe(0);
    expect(birthsOf([fold('2026-12-23T12:00:00Z', '2026-12-23')]).size).toBe(0);
  });

  it('counts up to the clock tolerance after its own fold (a fast clock), none past it', () => {
    expect(birthsOf([fold('2026-12-23T12:00:00Z', '2026-12-23T12:00:50Z')]).size).toBe(1);
    expect(birthsOf([fold('2026-12-23T12:00:00Z', '2026-12-23T12:05:00Z')]).size).toBe(1);
    expect(birthsOf([fold('2026-12-23T12:00:00Z', '2026-12-23T12:05:01Z')]).size).toBe(0);
  });
});
