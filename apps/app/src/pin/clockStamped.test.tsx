import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type PinSession, type StaffSession } from '@tamal/api-client';
import { noteServerTime, resetServerClock, stampOf, startStamping } from '../local/serverClock';
import { ClockNote } from '../shell/ClockNote';
import { CLOCK_ES, clockNoteOf } from './clockNote';
import { newPinSession, StaffTokens } from './pinSession';

/** TM-2153: a tablet 27 h ahead stamps its PIN on the server's clock and still gets its token. */

const HOUR = 3_600_000;
const SERVER = Date.parse('2026-12-28T10:00:00Z');
const TABLET = SERVER + 27 * HOUR;
const text = (html: string) => html.replace(/<[^>]*>/g, '').replaceAll('&gt;', '>');

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

describe('the session of a tablet 27 h ahead (TM-2153)', () => {
  it('is not read as 27 h old and over by its own tokens', async () => {
    vi.useFakeTimers({ now: TABLET });
    noteServerTime(new Date(SERVER).toISOString(), TABLET);
    noteServerTime(new Date(SERVER).toISOString(), TABLET);
    startStamping();
    const session: PinSession = {
      id: 's1',
      staff_id: 'p1',
      device_id: 'd1',
      started_at: new Date(stampOf(TABLET)).toISOString(),
      proof: 'x',
    };
    const staff: StaffSession = {
      token: 'tok',
      expires_at: new Date(SERVER + 600_000).toISOString(),
      permissions: [],
      session_id: 's1',
      staff_id: 'p1',
    };
    const tokens = new StaffTokens(() => Promise.resolve(staff), session);
    await expect(tokens.token()).resolves.toBe('tok');
    // and a minute later the token is still the same one, not asked for again as expired
    vi.setSystemTime(TABLET + 60_000);
    await expect(tokens.token()).resolves.toBe('tok');
  });

  it('writes the PIN session on the server clock', async () => {
    vi.useFakeTimers({ now: TABLET });
    noteServerTime(new Date(SERVER).toISOString(), TABLET);
    noteServerTime(new Date(SERVER).toISOString(), TABLET);
    startStamping();
    const keys = { proofKey: new Uint8Array(32) } as never;
    const session = await newPinSession(keys, 'p1', 'd1', stampOf(TABLET));
    expect(session.started_at).toBe(new Date(SERVER).toISOString());
  });
});

describe('the yellow note while the gap is measured (TM-2153)', () => {
  it('stays while the measured gap is beyond the limit, with the body that says sales are safe', () => {
    const note = clockNoteOf(null, -27 * HOUR);
    expect(note).toEqual({ offsetMs: -27 * HOUR, refused: false });
    const html = renderToStaticMarkup(
      <ClockNote offsetMs={note?.offsetMs ?? null} refused={note?.refused ?? true} />,
    );
    expect(text(html)).toBe(
      'La hora de esta tablet está mal (adelantada 27 h). ' +
        'Corrígela en Ajustes > Fecha y hora. Tus ventas se guardan con la hora correcta.',
    );
    expect(CLOCK_ES.bodyStamped).not.toContain('no abren');
  });

  it('keeps the old words when the token was refused, and is quiet for a right clock', () => {
    expect(clockNoteOf(-30 * HOUR, -30 * HOUR)).toEqual({ offsetMs: -30 * HOUR, refused: true });
    expect(clockNoteOf(null, 20_000)).toBeNull();
    expect(clockNoteOf(null, null)).toBeNull();
  });
});
