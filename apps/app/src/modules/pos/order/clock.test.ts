import { describe, expect, it } from 'vitest';
import { clockOf } from './clock';

describe('the time a line was sent (#1038)', () => {
  it('reads in the location time zone, whatever the tablet clock says', () => {
    expect(clockOf('2026-12-16T19:42:00Z', 'America/Mexico_City')).toBe('13:42');
    expect(clockOf('2026-12-16T19:42:00Z', 'America/Tijuana')).toBe('11:42');
  });

  it('says nothing for a line not sent', () => {
    expect(clockOf(null, 'America/Mexico_City')).toBe('');
    expect(clockOf(undefined, 'America/Mexico_City')).toBe('');
  });
});
