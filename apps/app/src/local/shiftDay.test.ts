import { afterEach, describe, expect, it } from 'vitest';
import { businessDayStartMs, shiftDayOf } from './shiftDay';
import { noteServerTime, onServerClock, resetServerClock } from './serverClock';

/**
 * #1770 (proposed, recommended default "caja-de-ayer", waiter loop r38): an open drawer from an
 * earlier business day, by the location's corte boundary (its time zone and cutoff) on the
 * server's clock, never the tablet's. The demo location: Mexico City (UTC-6), cutoff 04:00.
 */

const LOCATION = { timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const at = (iso: string) => Date.parse(iso);
// Beto opened the drawer on Saturday 26 Dec at 11:21 a. m. (17:21 UTC)
const SATURDAY = { opened_at: '2026-12-26T17:21:00Z', business_date: '2026-12-26' };

afterEach(() => {
  resetServerClock();
});

describe("an open drawer's business day (#1770)", () => {
  it('a drawer of yesterday is one day behind, on another date, with its day and time', () => {
    // Sunday 27 Dec, 08:05 a. m.
    const day = shiftDayOf(SATURDAY, LOCATION, at('2026-12-27T14:05:00Z'));
    expect(day?.daysBehind).toBe(1);
    expect(day?.otherDate).toBe(true);
    expect(day?.date).toBe('sáb 26 dic');
    expect(day?.time).toMatch(/^11:21\s?a\.\s?m\.$/);
  });

  it("today's drawer is not behind and needs no date", () => {
    const today = { opened_at: '2026-12-27T12:05:00Z', business_date: '2026-12-27' };
    const day = shiftDayOf(today, LOCATION, at('2026-12-27T14:05:00Z'));
    expect(day?.daysBehind).toBe(0);
    expect(day?.otherDate).toBe(false);
  });

  it('before the cutoff the night is still the same business day; only the date differs', () => {
    // Sunday 27 Dec, 03:00 a. m.: still Saturday's business day
    const day = shiftDayOf(SATURDAY, LOCATION, at('2026-12-27T09:00:00Z'));
    expect(day?.daysBehind).toBe(0);
    expect(day?.otherDate).toBe(true);
  });

  it('at the cutoff it turns behind, one minute before it does not', () => {
    expect(shiftDayOf(SATURDAY, LOCATION, at('2026-12-27T09:59:00Z'))?.daysBehind).toBe(0);
    expect(shiftDayOf(SATURDAY, LOCATION, at('2026-12-27T10:00:00Z'))?.daysBehind).toBe(1);
  });

  it('opened after midnight but before the cutoff, it belongs to the night before', () => {
    // Sunday 27 Dec, 03:00 a. m. is Saturday's business day; at 08:05 it is behind, same date
    const late = { opened_at: '2026-12-27T09:00:00Z', business_date: '2026-12-26' };
    const day = shiftDayOf(late, LOCATION, at('2026-12-27T14:05:00Z'));
    expect(day?.daysBehind).toBe(1);
    expect(day?.otherDate).toBe(false);
    expect(day?.date).toBe('dom 27 dic');
  });

  it('three business days behind says so', () => {
    const old = { opened_at: '2026-12-24T17:21:00Z', business_date: '2026-12-24' };
    const day = shiftDayOf(old, LOCATION, at('2026-12-27T14:05:00Z'));
    expect(day?.daysBehind).toBe(3);
    expect(day?.date).toBe('jue 24 dic');
  });

  it('a business date ahead of the server (a tablet clock ahead at opening) is never behind', () => {
    const ahead = { opened_at: '2026-12-28T17:21:00Z', business_date: '2026-12-28' };
    expect(shiftDayOf(ahead, LOCATION, at('2026-12-27T14:05:00Z'))?.daysBehind).toBe(0);
  });

  it('no location, or a time zone it cannot read, gives nothing', () => {
    expect(shiftDayOf(SATURDAY, null, at('2026-12-27T14:05:00Z'))).toBeNull();
    const broken = { timezone: 'Nowhere/Atlantis', business_day_cutoff: '04:00' };
    expect(shiftDayOf(SATURDAY, broken, at('2026-12-27T14:05:00Z'))).toBeNull();
  });
});

describe("the tablet's clock never decides the day (#1770)", () => {
  it('a tablet 22 hours behind, still on Saturday, follows the server to Sunday', () => {
    const server = '2026-12-27T14:05:00Z';
    const tablet = at(server) - 22 * 3_600_000; // the tablet reads Saturday 10:05 a. m.
    // A gap over 3 hours is taken when two answers agree (`serverClock`)
    noteServerTime(server, tablet);
    noteServerTime(server, tablet);
    // On the tablet's own clock it would be today's drawer
    expect(shiftDayOf(SATURDAY, LOCATION, tablet)?.daysBehind).toBe(0);
    expect(shiftDayOf(SATURDAY, LOCATION, onServerClock(tablet))?.daysBehind).toBe(1);
  });

  it("a tablet 21 hours ahead, already on Sunday, keeps the server's Saturday", () => {
    const server = '2026-12-26T19:00:00Z'; // Saturday 1:00 p. m.
    const tablet = at(server) + 21 * 3_600_000; // the tablet reads Sunday 10:00 a. m.
    noteServerTime(server, tablet);
    noteServerTime(server, tablet);
    expect(shiftDayOf(SATURDAY, LOCATION, tablet)?.daysBehind).toBe(1);
    expect(shiftDayOf(SATURDAY, LOCATION, onServerClock(tablet))?.daysBehind).toBe(0);
  });
});

describe("the start of the location's business day (#1770, Lo más pedido)", () => {
  it('is the last cutoff: 04:00 in Mexico City, also before the cutoff (the day before)', () => {
    expect(businessDayStartMs(LOCATION, at('2026-12-27T14:05:00Z'))).toBe(
      at('2026-12-27T10:00:00Z'),
    );
    expect(businessDayStartMs(LOCATION, at('2026-12-27T09:00:00Z'))).toBe(
      at('2026-12-26T10:00:00Z'),
    );
  });

  it('is nothing for a time zone it cannot read', () => {
    const broken = { timezone: 'Nowhere/Atlantis', business_day_cutoff: '04:00' };
    expect(businessDayStartMs(broken, at('2026-12-27T14:05:00Z'))).toBeNull();
  });
});
