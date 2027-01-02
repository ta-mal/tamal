import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeviceClock } from '@tamal/api-client';
import { DeviceClockRows, deviceClockLine } from './DeviceClockAlerts';

const HOUR = 3_600_000;
const clock = (ahead: number, staff: string | null, name: string | null = null): DeviceClock => ({
  ahead_ms: ahead,
  device_id: `d-${String(ahead)}`,
  device_name: 'Barra',
  seen_at: '2026-12-28T10:00:00Z',
  staff_id: staff,
  staff_name: name,
});
const NAMES = new Map([['ana', 'Ana']]);
const text = (html: string) => html.replace(/<[^>]*>/g, '').replaceAll('&gt;', '>');

describe('the Alertas line of a tablet with the hour wrong (TM-2153)', () => {
  it('names the person of the tablet and says how far ahead, in whole hours', () => {
    expect(deviceClockLine(clock(27 * HOUR, 'ana'), NAMES)).toBe(
      'La tablet de Ana tiene la hora mal (27 h adelantada).',
    );
  });

  it("takes the server's name of the person first (a PIN session may not list the staff)", () => {
    expect(deviceClockLine(clock(27 * HOUR, 'beto', 'Beto'), new Map())).toBe(
      'La tablet de Beto tiene la hora mal (27 h adelantada).',
    );
  });

  it('says behind for a slow clock and minutes below one hour', () => {
    expect(deviceClockLine(clock(-2 * HOUR, 'ana'), NAMES)).toBe(
      'La tablet de Ana tiene la hora mal (2 h atrasada).',
    );
    expect(deviceClockLine(clock(12 * 60_000, 'ana'), NAMES)).toBe(
      'La tablet de Ana tiene la hora mal (12 min adelantada).',
    );
  });

  it('falls back to the device name with no person, or a person not known by name', () => {
    expect(deviceClockLine(clock(27 * HOUR, null), NAMES)).toBe(
      'La tablet Barra tiene la hora mal (27 h adelantada).',
    );
    expect(deviceClockLine(clock(27 * HOUR, 'zz'), NAMES)).toBe(
      'La tablet Barra tiene la hora mal (27 h adelantada).',
    );
  });

  it('adds the line about what happens to their sales, and shows nothing with no rows', () => {
    const html = renderToStaticMarkup(
      <DeviceClockRows clocks={[clock(27 * HOUR, 'ana')]} names={NAMES} />,
    );
    expect(text(html)).toBe(
      'La tablet de Ana tiene la hora mal (27 h adelantada).' +
        'Sus ventas se guardan en el día de hoy. Corrijan la hora en Ajustes > Fecha y hora de esa tablet.',
    );
    expect(renderToStaticMarkup(<DeviceClockRows clocks={[]} names={NAMES} />)).toBe('');
  });
});
