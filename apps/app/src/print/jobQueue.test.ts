import { testTicket } from '@tamal/tickets';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrintQueue, type PrintQueue, RETRY_DELAYS_MS, STALE_MS } from './jobQueue';
import type { PrintDriver, PrintJob, PrintOutcome } from './queue';

const ticket = {
  ...testTicket({
    printerName: 'Caja',
    settings: 'Epson',
    columns: 42,
    printedAt: '2026-12-14T18:00:00Z',
    timeZone: 'America/Mexico_City',
  }),
  openDrawer: true,
};

const job = (id = 'j1'): PrintJob => ({
  id,
  stationId: 'cashier',
  stationName: 'Caja',
  document: 'report',
  ticket,
});

function memory(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    get: (key: string) => data[key] ?? null,
    set: (key: string, value: string) => {
      data[key] = value;
    },
  };
}

function scripted(outcomes: PrintOutcome[]): PrintDriver & { seen: PrintJob[] } {
  const seen: PrintJob[] = [];
  return {
    seen,
    print: (each) => {
      seen.push(each);
      return Promise.resolve(outcomes.shift() ?? { ok: true });
    },
  };
}

let now = Date.parse('2026-12-14T18:00:00Z');
const clock = () => now;

function queueOf(driver: PrintDriver, kv = memory()): PrintQueue {
  return createPrintQueue({ driver: () => driver, store: kv, clock });
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const state = (queue: PrintQueue, id: string) => queue.jobs().find((each) => each.id === id)?.state;

beforeEach(() => {
  vi.useFakeTimers();
  now = Date.parse('2026-12-14T18:00:00Z');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the print queue', () => {
  it('prints a job and keeps it as printed', async () => {
    const driver = scripted([]);
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    expect(state(queue, 'j1')).toBe('printed');
    expect(driver.seen).toHaveLength(1);
  });

  it('holds a job while the printer does not answer and prints it when it comes back', async () => {
    const driver = scripted([{ ok: false, reason: 'offline' }]);
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    expect(state(queue, 'j1')).toBe('waiting');
    expect(queue.jobs()[0]?.reason).toBe('offline');
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] ?? 0);
    expect(state(queue, 'j1')).toBe('printed');
    expect(driver.seen).toHaveLength(2);
  });

  it('gives up after the last retry and says why', async () => {
    const driver = scripted(RETRY_DELAYS_MS.map(() => ({ ok: false, reason: 'offline' }) as const));
    driver.print = (each) => {
      driver.seen.push(each);
      return Promise.resolve({ ok: false, reason: 'offline' });
    };
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    for (const wait of RETRY_DELAYS_MS) await vi.advanceTimersByTimeAsync(wait);
    expect(state(queue, 'j1')).toBe('failed');
    expect(driver.seen).toHaveLength(RETRY_DELAYS_MS.length + 1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(driver.seen).toHaveLength(RETRY_DELAYS_MS.length + 1);
  });

  it('does not retry by itself when no printer is set up, and a person can retry later', async () => {
    const driver = scripted([{ ok: false, reason: 'no_printer' }]);
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    expect(state(queue, 'j1')).toBe('failed');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(driver.seen).toHaveLength(1);
    queue.retry('j1');
    await settle();
    expect(state(queue, 'j1')).toBe('printed');
  });

  it('never sends a job again after a timeout: it may be on paper, a person decides', async () => {
    const driver = scripted([{ ok: false, reason: 'timeout' }]);
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    expect(state(queue, 'j1')).toBe('uncertain');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(driver.seen).toHaveLength(1);
    queue.confirmPrinted('j1');
    expect(state(queue, 'j1')).toBe('printed');
  });

  it('prints one job at a time, in the order they came', async () => {
    const order: string[] = [];
    let release: (outcome: PrintOutcome) => void = () => undefined;
    const driver: PrintDriver = {
      print: (each) => {
        order.push(each.id);
        return each.id === 'a'
          ? new Promise((resolve) => {
              release = resolve;
            })
          : Promise.resolve({ ok: true });
      },
    };
    const queue = queueOf(driver);
    queue.submit(job('a'));
    queue.submit(job('b'));
    await settle();
    expect(order).toEqual(['a']);
    release({ ok: true });
    await settle();
    expect(order).toEqual(['a', 'b']);
  });

  it('a submit with a job id it already has changes nothing', async () => {
    const driver = scripted([]);
    const queue = queueOf(driver);
    queue.submit(job());
    queue.submit(job());
    await settle();
    expect(queue.jobs()).toHaveLength(1);
    expect(driver.seen).toHaveLength(1);
  });

  it('a reprint is a new job marked as a copy, and never opens the drawer', async () => {
    const driver = scripted([]);
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    const copyId = queue.reprintAsCopy('j1');
    await settle();
    expect(copyId).not.toBeNull();
    expect(driver.seen).toHaveLength(2);
    const second = driver.seen[1];
    expect(second?.id).not.toBe('j1');
    expect(second?.ticket.copy).toBe(true);
    expect(second?.ticket.openDrawer).toBeFalsy();
    expect(driver.seen[0]?.ticket.copy).toBeFalsy();
    expect(queue.jobs().find((each) => each.id === copyId)?.copy).toBe(true);
  });

  it('a reprint after a discarded copy never reuses an id the driver already printed', async () => {
    const driver = scripted([]);
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    const first = queue.reprintAsCopy('j1');
    const second = queue.reprintAsCopy('j1');
    await settle();
    if (first === null) throw new Error('no copy');
    queue.discard(first);
    const third = queue.reprintAsCopy('j1');
    await settle();
    expect(new Set([first, second, third]).size).toBe(3);
    expect(new Set(queue.jobs().map((each) => each.id)).size).toBe(queue.jobs().length);
    expect(driver.seen.map((each) => each.id)).toHaveLength(4);
  });

  it('retrying every held job at once (the printer is back)', async () => {
    const driver = scripted([
      { ok: false, reason: 'cover_open' },
      { ok: false, reason: 'paper_out' },
    ]);
    const queue = queueOf(driver);
    queue.submit(job('a'));
    queue.submit(job('b'));
    await settle();
    expect(queue.jobs().map((each) => each.state)).toEqual(['waiting', 'waiting']);
    queue.retryAll();
    await settle();
    expect(queue.jobs().map((each) => each.state)).toEqual(['printed', 'printed']);
  });

  it('a discarded job is gone and is never sent', async () => {
    const driver = scripted([{ ok: false, reason: 'offline' }]);
    const queue = queueOf(driver);
    queue.submit(job());
    await settle();
    queue.discard('j1');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(queue.jobs()).toHaveLength(0);
    expect(driver.seen).toHaveLength(1);
  });

  it('tells its listeners when a job changes', async () => {
    const queue = queueOf(scripted([]));
    let calls = 0;
    queue.subscribe(() => {
      calls += 1;
    });
    queue.submit(job());
    await settle();
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});

describe('a queue that was saved and the app started again', () => {
  it('a job that was printing is uncertain: the app may have died after the paper came out', async () => {
    const kv = memory();
    const first = queueOf({ print: () => new Promise<PrintOutcome>(() => undefined) }, kv);
    first.submit(job());
    await settle();
    const driver = scripted([]);
    const second = queueOf(driver, kv);
    expect(state(second, 'j1')).toBe('uncertain');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(driver.seen).toHaveLength(0);
  });

  it('a held job still comes out when the app starts again soon enough', async () => {
    const kv = memory();
    const first = queueOf(scripted([{ ok: false, reason: 'offline' }]), kv);
    first.submit(job());
    await settle();
    now += 60_000;
    const driver = scripted([]);
    const second = queueOf(driver, kv);
    second.retryAll();
    await settle();
    expect(state(second, 'j1')).toBe('printed');
  });

  it('a job held for too long does not come out by itself in the middle of a service', async () => {
    const kv = memory();
    const first = queueOf(scripted([{ ok: false, reason: 'offline' }]), kv);
    first.submit(job());
    await settle();
    now += STALE_MS + 1000;
    const driver = scripted([]);
    const second = queueOf(driver, kv);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state(second, 'j1')).toBe('failed');
    expect(second.jobs()[0]?.reason).toBe('stale');
    expect(driver.seen).toHaveLength(0);
  });

  it('ignores a saved job with no ticket', () => {
    const bad = { id: 'x', createdAt: 1, state: 'waiting', tries: 0, copy: false, job: {} };
    const queue = queueOf(
      scripted([]),
      memory({ 'tamal.print.queue': JSON.stringify({ version: 1, jobs: [bad] }) }),
    );
    expect(queue.jobs()).toEqual([]);
  });

  it('clear forgets every job, stops the retries and empties what was saved', async () => {
    const kv = memory();
    const driver = scripted([{ ok: false, reason: 'offline' }]);
    const queue = queueOf(driver, kv);
    queue.submit(job());
    await settle();
    queue.clear();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(queue.jobs()).toEqual([]);
    expect(driver.seen).toHaveLength(1);
    expect(queueOf(scripted([]), kv).jobs()).toEqual([]);
  });

  it('when it must drop jobs it drops printed ones before failed ones', async () => {
    const outcomes: PrintOutcome[] = [{ ok: false, reason: 'no_printer' }];
    const queue = queueOf(scripted(outcomes));
    queue.submit(job('failed-first'));
    await settle();
    for (let i = 0; i < 55; i += 1) {
      queue.submit(job(`p${String(i)}`));
      await settle();
    }
    expect(queue.jobs().some((each) => each.id === 'failed-first')).toBe(true);
  });

  it('ignores a saved queue it cannot read', () => {
    const queue = queueOf(scripted([]), memory({ 'tamal.print.queue': '{nope' }));
    expect(queue.jobs()).toEqual([]);
  });

  it('keeps only the latest finished jobs', async () => {
    const queue = queueOf(scripted([]));
    for (let i = 0; i < 70; i += 1) {
      queue.submit(job(`j${String(i)}`));
      await settle();
    }
    expect(queue.jobs().length).toBeLessThanOrEqual(50);
  });
});
