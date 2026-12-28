import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { businessDate } from './orderDocs';

/**
 * #1776: the tablet's business date of an instant (Caja's day, #1770; every order's
 * `business_date`) is the server's (`tamal_pos_core.context.business_date`), tested against the
 * same cases (`packages/api-contracts/vectors/business_day.json`): the cutoff as the server sends
 * it (`HH:MM:SS`, with its seconds and any fraction), and zones with summer time.
 */
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/business_day.json', import.meta.url),
    'utf8',
  ),
) as {
  cases: { name: string; at: string; timezone: string; cutoff: string; business_date: string }[];
};

describe('the business date is the contract vectors (#1776)', () => {
  it('answers every case as the server does', () => {
    expect(VECTORS.cases.length).toBe(17);
    for (const c of VECTORS.cases) {
      expect({ name: c.name, day: businessDate(c.at, c.timezone, c.cutoff) }).toEqual({
        name: c.name,
        day: c.business_date,
      });
    }
  });

  it('still reads a cutoff written HH:MM, as the tablet’s own fixtures do', () => {
    expect(businessDate('2026-12-27T09:59:00Z', 'America/Mexico_City', '04:00')).toBe('2026-12-26');
    expect(businessDate('2026-12-27T10:00:00Z', 'America/Mexico_City', '04:00')).toBe('2026-12-27');
  });
});
