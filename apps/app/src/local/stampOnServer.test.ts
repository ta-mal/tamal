import { describe, expect, it } from 'vitest';
import { stampOnServer } from './shiftDay';

/**
 * #1776: what this tablet stamped on Caja (a cash movement, the opening's fallback) reads as the
 * opening line does since #1770: on the server's clock (`toServerClock`), in the location's time
 * zone, with its date when that is not today's (calendar or business day, the corte's cutoff).
 * Fixed clocks around the demo location's 04:00 cutoff (Mexico City, UTC-6).
 */

const LOCATION = { timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const at = (iso: string) => Date.parse(iso);
const SUNDAY_8 = at('2026-12-27T14:05:00Z'); // Sunday 08:05 a. m. on the server's clock
const HOUR = 3_600_000;
const sameClock = (ms: number) => ms;
/** "07:30 a. m." as the platform writes it (its spaces may be narrow ones). */
const clock = (hm: string, half: 'a' | 'p') => new RegExp(String.raw`^${hm}\s?${half}\.\s?m\.$`);

describe("a time Caja shows, on the server's clock in the location's zone (#1776)", () => {
  it("today's stamp reads its time alone, in the location's zone", () => {
    // 13:30 UTC is 07:30 a. m. in Mexico City, whatever the tablet's own zone
    const stamp = stampOnServer('2026-12-27T13:30:00Z', LOCATION, SUNDAY_8, sameClock);
    expect(stamp?.date).toBeNull();
    expect(stamp?.time).toMatch(clock('07:30', 'a'));
  });

  it('a stamp of yesterday names its date', () => {
    const stamp = stampOnServer('2026-12-26T17:21:00Z', LOCATION, SUNDAY_8, sameClock);
    expect(stamp?.date).toBe('sáb 26 dic');
    expect(stamp?.time).toMatch(clock('11:21', 'a'));
  });

  it('the same business day on another date (past midnight, before the cutoff) is dated', () => {
    // Saturday 11:00 p. m. read on Sunday at 03:30 a. m.: both Saturday's business day
    const stamp = stampOnServer(
      '2026-12-27T05:00:00Z',
      LOCATION,
      at('2026-12-27T09:30:00Z'),
      sameClock,
    );
    expect(stamp?.date).toBe('sáb 26 dic');
    expect(stamp?.time).toMatch(clock('11:00', 'p'));
  });

  it('a tablet 30 hours slow: its stamp goes on the server clock, so a movement now is today', () => {
    const slow = (ms: number) => ms + 30 * HOUR;
    const stamped = new Date(SUNDAY_8 - 30 * HOUR).toISOString(); // the tablet's Saturday
    const stamp = stampOnServer(stamped, LOCATION, SUNDAY_8, slow);
    expect(stamp?.date).toBeNull();
    expect(stamp?.time).toMatch(clock('08:05', 'a'));
  });

  it('a tablet 30 hours ahead: its Monday stamp is the server’s Sunday morning', () => {
    const fast = (ms: number) => ms - 30 * HOUR;
    const stamped = new Date(SUNDAY_8 + 30 * HOUR).toISOString();
    const stamp = stampOnServer(stamped, LOCATION, SUNDAY_8, fast);
    expect(stamp?.date).toBeNull();
    expect(stamp?.time).toMatch(clock('08:05', 'a'));
  });

  it('with no location: the time alone, on the server clock', () => {
    const stamp = stampOnServer('2026-12-26T17:21:00Z', null, SUNDAY_8, sameClock);
    expect(stamp?.date).toBeNull();
    expect(stamp?.time).toMatch(/^\d{2}:\d{2}/);
  });

  it('a zone or a clock it cannot read: the time alone; a stamp it cannot read: nothing', () => {
    const nowhere = { ...LOCATION, timezone: 'Nowhere/Here' };
    expect(stampOnServer('2026-12-27T13:30:00Z', nowhere, SUNDAY_8, sameClock)?.date).toBeNull();
    const past = stampOnServer('2026-12-27T13:30:00Z', LOCATION, 8.64e15 + 1, sameClock);
    expect(past?.date).toBeNull();
    expect(past?.time).toMatch(clock('07:30', 'a'));
    expect(stampOnServer('not a time', LOCATION, SUNDAY_8, sameClock)).toBeNull();
    expect(stampOnServer('2026-12-27T13:30:00Z', LOCATION, SUNDAY_8, () => 8.64e15 + 1)).toBeNull();
  });
});
