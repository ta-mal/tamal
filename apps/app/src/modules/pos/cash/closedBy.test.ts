import type { ShiftReport } from '@tamal/api-client';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from '@tamal/tickets/samples';
import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { closedByOf } from './closedBy';

/** #1970 (waiter loop r90 nit): the corte's top card says who closed the shift, and when. */
describe('who closed the shift (#1970)', () => {
  const closed = (by: string): ShiftReport => {
    const shift = SAMPLE_SHIFT_REPORT.shift;
    if (shift.close == null) throw new Error('the sample shift is closed');
    return { ...SAMPLE_SHIFT_REPORT, shift: { ...shift, close: { ...shift.close, by } } };
  };

  it('names the closer from the tablet staff, at the local time', () => {
    const context = { ...SAMPLE_CONTEXT, staff: { ...SAMPLE_CONTEXT.staff, m1: 'Marisol' } };
    const said = closedByOf(closed('m1'), context);
    expect(said).toMatch(/^Cerró Marisol a las \d{2}:\d{2}$/);
  });

  it('says ? for a person the tablet cannot name, and nothing for an open shift', () => {
    expect(closedByOf(closed('nobody'), SAMPLE_CONTEXT)).toMatch(/^Cerró \? a las /);
    const open = { ...SAMPLE_SHIFT_REPORT.shift, status: 'open' as const, close: null };
    expect(closedByOf({ ...SAMPLE_SHIFT_REPORT, shift: open }, SAMPLE_CONTEXT)).toBeNull();
  });

  it('renames the button that only shows the last corte again', () => {
    expect(S.pos.cash.recountLast).toBe('Ver el corte del último turno');
  });
});
