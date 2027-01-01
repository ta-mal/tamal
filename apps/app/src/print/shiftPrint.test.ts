import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from '@tamal/tickets/samples';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrintQueue } from './jobQueue';
import type { PrintDriver, PrintJob, PrintOutcome } from './queue';
import { printShiftReport } from './shiftPrint';

function setup(outcomes: PrintOutcome[] = []) {
  const seen: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      seen.push(job);
      return Promise.resolve(outcomes.shift() ?? { ok: true });
    },
  };
  const data: Record<string, string> = {};
  const queue = createPrintQueue({
    driver: () => driver,
    store: { get: (k) => data[k] ?? null, set: (k, v) => void (data[k] = v) },
  });
  const press = () =>
    printShiftReport(queue, {
      shiftId: 'sh-1',
      report: SAMPLE_SHIFT_REPORT,
      context: SAMPLE_CONTEXT,
      nowIso: '2026-12-14T18:00:00Z',
    });
  return { seen, queue, press };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('printing the corte', () => {
  it('prints it on the receipts printer, then a second press is a marked copy', async () => {
    const { seen, press } = setup();
    expect(press()).toBe('printing');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen[0]?.document).toBe('report');
    expect(seen[0]?.ticket.kind).toBe('shift_report');
    expect(seen[0]?.ticket.copy).toBeFalsy();
    expect(press()).toBe('copy');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.ticket.copy).toBe(true);
  });

  it('a past corte (#2000) comes out marked REIMPRESIÓN on its first press, drawer shut', async () => {
    const { seen, queue } = setup();
    const again = () =>
      printShiftReport(queue, {
        shiftId: 'sh-1',
        report: SAMPLE_SHIFT_REPORT,
        context: SAMPLE_CONTEXT,
        nowIso: '2026-12-14T18:00:00Z',
        reprint: true,
      });
    expect(again()).toBe('copy');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen[0]?.ticket.copy).toBe(true);
    expect(seen[0]?.ticket.openDrawer).toBeFalsy();
    // held as a copy, so the job list marks it and Caja's own corte never takes it for the original
    expect(queue.jobs()[0]?.copy).toBe(true);
    expect(again()).toBe('copy');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.ticket.copy).toBe(true);
  });

  it('a corte printed, discarded and asked for again is a new job, never the old id', async () => {
    const { seen, queue, press } = setup();
    press();
    await vi.advanceTimersByTimeAsync(0);
    const id = queue.jobs()[0]?.id ?? '';
    queue.discard(id);
    expect(press()).toBe('printing');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.id).not.toBe(seen[0]?.id);
    expect(seen[1]?.ticket.copy).toBeFalsy();
  });

  it('a corte that never came out is tried again, not printed as a copy of nothing', async () => {
    const { seen, press } = setup([{ ok: false, reason: 'no_printer' }]);
    press();
    await vi.advanceTimersByTimeAsync(0);
    expect(press()).toBe('printing');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.ticket.copy).toBeFalsy();
  });
});
