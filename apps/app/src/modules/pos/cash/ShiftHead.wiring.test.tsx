import type { Centavos, Shift } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerClock } from '../../../local/serverClock';
import { OpenedLine, useShiftDay } from './ShiftHead';

/**
 * #1776 (review of #1770): `useShiftDay` hands `shiftDayOf` whether the server's clock is known
 * yet (`serverClockKnown`). Before any pull answer since a reload "now" is the tablet's own
 * clock, so the server's `received_at` must not count: it would mix two clocks. Fixed clocks:
 * the tablet reads Sunday 08:05 a. m. in Mexico City (cutoff 04:00).
 */

const LOCATION = { timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const SUNDAY_8 = Date.parse('2026-12-27T14:05:00Z');
const DEVICE = '0195f000-0000-7000-8000-0000000000cc';
const BETO = '0195f000-0000-7000-8000-000000000002';

/**
 * A drawer this tablet stamped a minute ago (its clock), which the server says it received on
 * Saturday (its clock): on the server's clock it is yesterday's, on the tablet's alone today's.
 */
const drawer: Pick<Shift, 'opened_at' | 'received'> = {
  opened_at: '2026-12-27T14:04:00Z',
  received: [
    {
      device_id: DEVICE,
      received_at: '2026-12-26T17:21:00Z',
      opening: {
        device_id: DEVICE,
        opened_at: '2026-12-27T14:04:00Z',
        opened_by: BETO,
        opening_float: 50000 as Centavos,
      },
    },
  ],
};

function Probe() {
  const day = useShiftDay(drawer, LOCATION);
  return <p>{day === null ? 'none' : `behind ${String(day.daysBehind)}`}</p>;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SUNDAY_8);
  resetServerClock();
});

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

describe("Caja's day hook and the server's clock (#1776)", () => {
  it('before any answer the received_at does not count: the drawer reads today’s', () => {
    expect(renderToStaticMarkup(<Probe />)).toBe('<p>behind 0</p>');
  });

  it('once an answer set the server clock, the received_at counts: yesterday’s', () => {
    noteServerTime(new Date(SUNDAY_8).toISOString(), SUNDAY_8);
    expect(renderToStaticMarkup(<Probe />)).toBe('<p>behind 1</p>');
  });
});

describe("the opening line with no day reads Caja's clock (#1776)", () => {
  it('its time is the one Caja’s clock gives, not the tablet’s', () => {
    const shift = {
      id: '0195f000-0000-7000-8000-0000000000aa',
      location_id: '0195f000-0000-7000-8000-0000000000bb',
      device_id: DEVICE,
      business_date: '2026-12-27',
      opened_at: '2026-12-27T14:04:00Z',
      opened_by: BETO,
      opening_float: 50000 as Centavos,
      status: 'open',
      updated_at: '2026-12-27T14:04:00Z',
      flags: [],
      received: [],
    } satisfies Shift;
    const html = renderToStaticMarkup(
      <OpenedLine
        shift={shift}
        staffNames={new Map([[BETO, 'Beto']])}
        permissions={[]}
        day={null}
        stampOf={() => ({ date: null, time: '08:04 a. m.' })}
      />,
    );
    expect(html).toContain('Abrió Beto a las 08:04 a. m.');
  });
});
