import type { Centavos, Shift } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { businessDayStartMs, shiftDayOf } from './shiftDay';
import { noteServerTime, onServerClock, resetServerClock } from './serverClock';

/**
 * #1770 (proposed, recommended default "caja-de-ayer", waiter loop r38): an open drawer from an
 * earlier business day, by the location's corte boundary (its time zone and cutoff), with both
 * instants on the server's clock, never the tablet's. The demo location: Mexico City (UTC-6),
 * cutoff 04:00.
 */

const LOCATION = { timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const at = (iso: string) => Date.parse(iso);
const DEVICE = '0195f000-0000-7000-8000-0000000000cc';
const BETO = '0195f000-0000-7000-8000-000000000002';

type Opened = Pick<Shift, 'opened_at' | 'received'>;
/** A drawer the server received at `receivedAt` (its clock); `openedAt` is the tablet's stamp. */
function received(receivedAt: string, openedAt: string = receivedAt): Opened {
  return {
    opened_at: openedAt,
    received: [
      {
        device_id: DEVICE,
        received_at: receivedAt,
        opening: {
          device_id: DEVICE,
          opened_at: openedAt,
          opened_by: BETO,
          opening_float: 50000 as Centavos,
        },
      },
    ],
  };
}
/** A drawer opened on this tablet that the server has not received yet. */
const local = (openedAt: string): Opened => ({ opened_at: openedAt, received: [] });

// Beto opened the drawer on Saturday 26 Dec at 11:21 a. m. (17:21 UTC)
const SATURDAY = received('2026-12-26T17:21:00Z');
const SUNDAY_8 = at('2026-12-27T14:05:00Z'); // Sunday 08:05 a. m.

afterEach(() => {
  resetServerClock();
});

describe("an open drawer's business day (#1770)", () => {
  it('a drawer of yesterday is one day behind, one calendar day, with its day and time', () => {
    const day = shiftDayOf(SATURDAY, LOCATION, SUNDAY_8);
    expect(day?.daysBehind).toBe(1);
    expect(day?.calendarDays).toBe(1);
    expect(day?.date).toBe('sáb 26 dic');
    expect(day?.time).toMatch(/^11:21\s?a\.\s?m\.$/);
  });

  it("today's drawer is not behind and on today's date", () => {
    const day = shiftDayOf(received('2026-12-27T12:05:00Z'), LOCATION, SUNDAY_8);
    expect(day?.daysBehind).toBe(0);
    expect(day?.calendarDays).toBe(0);
  });

  it('before the cutoff the night is still the same business day; only the date differs', () => {
    // Sunday 27 Dec, 03:00 a. m.: still Saturday's business day
    const day = shiftDayOf(SATURDAY, LOCATION, at('2026-12-27T09:00:00Z'));
    expect(day?.daysBehind).toBe(0);
    expect(day?.calendarDays).toBe(1);
  });

  it('at the cutoff it turns behind, one minute before it does not', () => {
    expect(shiftDayOf(SATURDAY, LOCATION, at('2026-12-27T09:59:00Z'))?.daysBehind).toBe(0);
    expect(shiftDayOf(SATURDAY, LOCATION, at('2026-12-27T10:00:00Z'))?.daysBehind).toBe(1);
  });

  it('opened after midnight but before the cutoff, it belongs to the night before', () => {
    // Sunday 03:00 a. m. is Saturday's business day; at 08:05 it is behind, on the same date
    const day = shiftDayOf(received('2026-12-27T09:00:00Z'), LOCATION, SUNDAY_8);
    expect(day?.daysBehind).toBe(1);
    expect(day?.calendarDays).toBe(0);
    expect(day?.date).toBe('dom 27 dic');
  });

  it('opened Saturday 03:00 and read Sunday 08:05: two business days, one calendar day', () => {
    const day = shiftDayOf(received('2026-12-26T09:00:00Z'), LOCATION, SUNDAY_8);
    expect(day?.daysBehind).toBe(2);
    expect(day?.calendarDays).toBe(1); // "ayer (sáb 26 dic …)", never "hace 2 días"
  });

  it('three days behind says so', () => {
    const day = shiftDayOf(received('2026-12-24T17:21:00Z'), LOCATION, SUNDAY_8);
    expect(day?.daysBehind).toBe(3);
    expect(day?.calendarDays).toBe(3);
    expect(day?.date).toBe('jue 24 dic');
  });

  it('an opening after now (a server answer out of order) is never behind', () => {
    const day = shiftDayOf(received('2026-12-28T17:21:00Z'), LOCATION, SUNDAY_8);
    expect(day?.daysBehind).toBe(0);
    expect(day?.calendarDays).toBe(0);
  });

  it('a server clock past the calendar gives nothing, never a crash (security review r1)', () => {
    const past = 8.64e15 + 1; // beyond the last instant a Date can hold
    expect(shiftDayOf(SATURDAY, LOCATION, past)).toBeNull();
    expect(shiftDayOf(SATURDAY, LOCATION, Number.NaN)).toBeNull();
    expect(shiftDayOf(local('2026-12-26T17:21:00Z'), LOCATION, SUNDAY_8, () => past)).toBeNull();
    expect(businessDayStartMs(LOCATION, past)).toBeNull();
  });

  it('no location, or a time zone it cannot read, gives nothing', () => {
    expect(shiftDayOf(SATURDAY, null, SUNDAY_8)).toBeNull();
    const broken = { timezone: 'Nowhere/Atlantis', business_day_cutoff: '04:00' };
    expect(shiftDayOf(SATURDAY, broken, SUNDAY_8)).toBeNull();
  });
});

describe("the tablet's clock never decides the day (#1770, skeptic review r1)", () => {
  it('a drawer a tablet 22 hours slow opened a minute ago is today’s, received or not', () => {
    const server = '2026-12-27T14:05:00Z';
    const tablet = at(server) - 22 * 3_600_000; // the tablet reads Saturday 10:05 a. m.
    // A gap over 3 hours is taken when two answers agree (`serverClock`)
    noteServerTime(server, tablet);
    noteServerTime(server, tablet);
    const stamped = new Date(tablet - 60_000).toISOString(); // the tablet's opened_at
    // not received yet: its stamp is put on the server's clock
    const fresh = shiftDayOf(local(stamped), LOCATION, onServerClock(tablet), onServerClock);
    expect(fresh?.daysBehind).toBe(0);
    expect(fresh?.calendarDays).toBe(0);
    expect(fresh?.time).toMatch(/^08:04\s?a\.\s?m\.$/);
    // received: the server's own clock at arrival
    const pushed = received('2026-12-27T14:04:30Z', stamped);
    expect(shiftDayOf(pushed, LOCATION, onServerClock(tablet), onServerClock)?.daysBehind).toBe(0);
  });

  it('a tablet 22 hours slow still sees the server’s Sunday for Saturday’s drawer', () => {
    const server = '2026-12-27T14:05:00Z';
    const tablet = at(server) - 22 * 3_600_000; // on its own clock still Saturday
    noteServerTime(server, tablet);
    noteServerTime(server, tablet);
    expect(shiftDayOf(SATURDAY, LOCATION, tablet)?.daysBehind).toBe(0);
    expect(shiftDayOf(SATURDAY, LOCATION, onServerClock(tablet), onServerClock)?.daysBehind).toBe(
      1,
    );
  });

  it("a tablet 21 hours ahead, already on Sunday, keeps the server's Saturday", () => {
    const server = '2026-12-26T19:00:00Z'; // Saturday 1:00 p. m.
    const tablet = at(server) + 21 * 3_600_000; // the tablet reads Sunday 10:00 a. m.
    noteServerTime(server, tablet);
    noteServerTime(server, tablet);
    // it stamped Saturday's opening 21 hours ahead too: Sunday 08:21 a. m.
    const ahead = received('2026-12-26T17:21:00Z', '2026-12-27T14:21:00Z');
    expect(shiftDayOf(SATURDAY, LOCATION, tablet)?.daysBehind).toBe(1); // "now" on its own clock
    const day = shiftDayOf(ahead, LOCATION, onServerClock(tablet), onServerClock);
    expect(day?.daysBehind).toBe(0);
    expect(day?.date).toBe('sáb 26 dic');
  });

  it('a drawer opened offline last night and pushed this morning is still last night’s', () => {
    // opened Saturday 11:00 p. m. on a right clock, received Sunday 06:00 a. m. (after the cutoff)
    const late = received('2026-12-27T12:00:00Z', '2026-12-27T05:00:00Z');
    const day = shiftDayOf(late, LOCATION, SUNDAY_8);
    expect(day?.daysBehind).toBe(1);
    expect(day?.date).toBe('sáb 26 dic');
    expect(day?.time).toMatch(/^11:00\s?p\.\s?m\.$/);
  });

  it('before any answer since a reload, only the tablet’s own stamp counts (skeptic review r2)', () => {
    // A tablet 20 hours fast opened a drawer at a real Sunday 08:00 a. m. (it stamped Monday
    // 04:00 a. m.; the server received it at its Sunday 08:00) and reloads five minutes later,
    // before any answer: its own clock reads Monday 04:05 a. m.
    const fast = received('2026-12-27T14:00:00Z', '2026-12-28T10:00:00Z');
    const tabletNow = at('2026-12-28T10:05:00Z');
    // the server's stamp against the tablet's "now" would call the fresh drawer yesterday's
    expect(shiftDayOf(fast, LOCATION, tabletNow, (ms) => ms, true)?.daysBehind).toBe(1);
    // one clock: the tablet's stamp against the tablet's now, today's
    expect(shiftDayOf(fast, LOCATION, tabletNow, (ms) => ms, false)?.daysBehind).toBe(0);
  });

  it('the earliest opening the server received counts', () => {
    const twice: Opened = {
      ...received('2026-12-27T13:00:00Z'),
      received: [
        ...(received('2026-12-27T13:00:00Z').received ?? []),
        ...(received('2026-12-26T17:21:00Z').received ?? []),
      ],
    };
    expect(shiftDayOf(twice, LOCATION, SUNDAY_8)?.date).toBe('sáb 26 dic');
  });
});

describe("the start of the location's business day (#1770, Lo más pedido)", () => {
  it('is the last cutoff: 04:00 in Mexico City, also before the cutoff (the day before)', () => {
    expect(businessDayStartMs(LOCATION, SUNDAY_8)).toBe(at('2026-12-27T10:00:00Z'));
    expect(businessDayStartMs(LOCATION, at('2026-12-27T09:00:00Z'))).toBe(
      at('2026-12-26T10:00:00Z'),
    );
  });

  it('is nothing for a time zone it cannot read', () => {
    const broken = { timezone: 'Nowhere/Atlantis', business_day_cutoff: '04:00' };
    expect(businessDayStartMs(broken, SUNDAY_8)).toBeNull();
  });
});
