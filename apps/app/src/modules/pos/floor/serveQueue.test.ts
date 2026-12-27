import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServeQueue, type ServeCommands } from './serveQueue';

/**
 * #1543: a "Lista para servir" tap waits out its 5 s "Deshacer" before the `served` mark is
 * saved, always with the commands of the person who tapped (never whoever is signed in by then).
 */

const TARGETS = [{ orderId: 'o1', lineIds: ['l1', 'l2'] }];

function person() {
  const calls: { orderId: string; lineIds: readonly string[] }[] = [];
  const commands: ServeCommands = {
    markServed: (orderId, lineIds) => {
      calls.push({ orderId, lineIds });
      return Promise.resolve();
    },
  };
  return { calls, commands };
}

describe('the served marks waiting out their Deshacer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves after the delay with the tapper, even if another person signs in meanwhile', async () => {
    const ana = person();
    const beto = person();
    const queue = createServeQueue(() => undefined, 5_000);
    await queue.hold(TARGETS, ana.commands);
    // Beto signs in within the 5 s and taps another table.
    await queue.hold([{ orderId: 'o2', lineIds: ['l9'] }], beto.commands);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(ana.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(ana.calls).toEqual([{ orderId: 'o1', lineIds: ['l1', 'l2'] }]);
    expect(beto.calls).toEqual([{ orderId: 'o2', lineIds: ['l9'] }]);
  });

  it('Deshacer drops it unsaved; after the save it is too late', async () => {
    const ana = person();
    const queue = createServeQueue(() => undefined, 5_000);
    const first = await queue.hold(TARGETS, ana.commands);
    expect(await queue.undo(first)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ana.calls).toEqual([]);
    const second = await queue.hold(TARGETS, ana.commands);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await queue.undo(second)).toBe(false);
    expect(ana.calls).toHaveLength(1);
  });

  it('leaving the floor (or a lock) saves what waits, with the tapper, once', async () => {
    const ana = person();
    const queue = createServeQueue(() => undefined, 5_000);
    await queue.hold(TARGETS, ana.commands);
    queue.flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ana.calls).toEqual([{ orderId: 'o1', lineIds: ['l1', 'l2'] }]);
  });

  it('a save that fails is reported with its dishes, so the chip comes back', async () => {
    const failed: { message: string; lineIds: string[] }[] = [];
    const broken: ServeCommands = { markServed: () => Promise.reject(new Error('disk full')) };
    const queue = createServeQueue((error, targets) => {
      failed.push({
        message: error instanceof Error ? error.message : '',
        lineIds: targets.flatMap((t) => t.lineIds),
      });
    }, 5_000);
    await queue.hold(TARGETS, broken);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(failed).toEqual([{ message: 'disk full', lineIds: ['l1', 'l2'] }]);
  });

  it('#1550: a table with two orders saves each; only the failed one’s dishes come back', async () => {
    const failed: string[][] = [];
    const saved: string[] = [];
    const firstBreaks: ServeCommands = {
      markServed: (orderId) => {
        if (orderId === 'o1') return Promise.reject(new Error('disk full'));
        saved.push(orderId);
        return Promise.resolve();
      },
    };
    const queue = createServeQueue((_, targets) => {
      failed.push(targets.flatMap((t) => t.lineIds));
    }, 5_000);
    await queue.hold([...TARGETS, { orderId: 'o2', lineIds: ['l3'] }], firstBreaks);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(saved).toEqual(['o2']);
    expect(failed).toEqual([['l1', 'l2']]);
  });

  it('#1550: a save that throws at once still lets the other orders save', async () => {
    const failed: string[][] = [];
    const saved: string[] = [];
    const throwsFirst: ServeCommands = {
      markServed: (orderId) => {
        if (orderId === 'o1') throw new Error('no session');
        saved.push(orderId);
        return Promise.resolve();
      },
    };
    const queue = createServeQueue((_, targets) => {
      failed.push(targets.flatMap((t) => t.lineIds));
    }, 5_000);
    await queue.hold([...TARGETS, { orderId: 'o2', lineIds: ['l3'] }], throwsFirst);
    queue.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual(['o2']);
    expect(failed).toEqual([['l1', 'l2']]);
  });

  it('#1550: the mark carries the time of the tap, not of the save 5 s later', async () => {
    const at: (number | undefined)[] = [];
    const commands: ServeCommands = {
      markServed: (_orderId, _lineIds, tappedAt) => {
        at.push(tappedAt);
        return Promise.resolve();
      },
    };
    vi.setSystemTime(Date.parse('2026-12-26T20:00:00Z'));
    const queue = createServeQueue(() => undefined, 5_000);
    await queue.hold(TARGETS, commands);
    await vi.advanceTimersByTimeAsync(5_000);
    // Leaving the floor saves at once, still with its own tap's time.
    vi.setSystemTime(Date.parse('2026-12-26T20:01:00Z'));
    await queue.hold(TARGETS, commands);
    vi.setSystemTime(Date.parse('2026-12-26T20:01:03Z'));
    queue.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(at).toEqual([Date.parse('2026-12-26T20:00:00Z'), Date.parse('2026-12-26T20:01:00Z')]);
  });

  it('#1685: the mark names the REHACERs the tap served', async () => {
    const named: (readonly string[] | undefined)[] = [];
    const commands: ServeCommands = {
      markServed: (_orderId, _lineIds, _tappedAt, remakeIds) => {
        named.push(remakeIds);
        return Promise.resolve();
      },
    };
    const queue = createServeQueue(() => undefined, 5_000);
    await queue.hold([{ orderId: 'o1', lineIds: ['l1'], remakeIds: ['r1'] }, ...TARGETS], commands);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(named).toEqual([['r1'], undefined]);
  });
});
