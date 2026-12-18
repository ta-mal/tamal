import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentPrintDriver, type PrintJob, setPrintDriver } from './queue';

const JOB = { id: 'j', stationId: 's', stationName: 'Cocina', ticket: {} } as unknown as PrintJob;

afterEach(() => {
  setPrintDriver(null);
  vi.useRealTimers();
});

describe('the print driver in use', () => {
  it('says there is no printer when the shell plugged none in', async () => {
    expect(await currentPrintDriver().print(JOB)).toEqual({ ok: false, reason: 'no_printer' });
  });

  it('turns a printer that never answers into a timeout, so the tablet is not stuck behind it', async () => {
    vi.useFakeTimers();
    setPrintDriver({ print: () => new Promise(() => undefined) });
    const answer = currentPrintDriver(5000).print(JOB);
    await vi.advanceTimersByTimeAsync(5001);
    expect(await answer).toEqual({ ok: false, reason: 'timeout' });
  });

  it('turns a driver that throws, or answers nonsense, into a printer that is offline', async () => {
    setPrintDriver({ print: () => Promise.reject(new Error('boom')) });
    expect(await currentPrintDriver().print(JOB)).toEqual({ ok: false, reason: 'offline' });
    setPrintDriver({
      print: () => Promise.resolve({ ok: false, reason: 'weird' } as unknown as never),
    });
    expect(await currentPrintDriver().print(JOB)).toEqual({ ok: false, reason: 'offline' });
  });

  it('passes a good answer through', async () => {
    setPrintDriver({ print: () => Promise.resolve({ ok: true }) });
    expect(await currentPrintDriver().print(JOB)).toEqual({ ok: true });
  });

  it('#1073: keeps the shell’s "ready" check, guarded like printing', async () => {
    vi.useFakeTimers();
    const print = () => Promise.resolve({ ok: true } as const);
    setPrintDriver({ print, ready: () => Promise.resolve({ ok: false, reason: 'cover_open' }) });
    expect(await currentPrintDriver().ready?.()).toEqual({ ok: false, reason: 'cover_open' });
    setPrintDriver({ print, ready: () => new Promise(() => undefined) });
    const answer = currentPrintDriver(5000).ready?.();
    await vi.advanceTimersByTimeAsync(5001);
    expect(await answer).toEqual({ ok: false, reason: 'timeout' });
    setPrintDriver({ print, ready: () => Promise.reject(new Error('boom')) });
    expect(await currentPrintDriver().ready?.()).toEqual({ ok: false, reason: 'offline' });
  });

  it('#1073: a tablet with no printer is not ready', async () => {
    expect(await currentPrintDriver().ready?.()).toEqual({ ok: false, reason: 'no_printer' });
  });
});
