import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeldServe } from '../../../local/heldServes';
import {
  createServeQueue,
  type ServeCommands,
  type ServeKeep,
  servedIds,
  untakenTargets,
} from './serveQueue';

/**
 * #1762: a "Lista para servir" tap is written down before the chip goes, with its tapper, its
 * tap's time and an event id per order, so a tablet that closes within the 5 s "Deshacer" saves
 * it when it opens again; the record goes once the save settled or "Deshacer" dropped the tap.
 */

const TARGETS = [
  { orderId: 'o1', lineIds: ['l1'] },
  { orderId: 'o2', lineIds: ['l2'], remakeIds: ['r2'] },
];

function keeper() {
  const kept = new Map<string, Omit<HeldServe, 'device'>>();
  const keep: ServeKeep = {
    put: (mark) => {
      kept.set(mark.id, mark);
      return Promise.resolve();
    },
    drop: (id) => {
      kept.delete(id);
      return Promise.resolve();
    },
  };
  return { kept, keep };
}

function person(fail = false) {
  const calls: { orderId: string; eventId: string | undefined }[] = [];
  const commands: ServeCommands = {
    markServed: (orderId, _lineIds, _tappedAt, _remakeIds, eventId) => {
      calls.push({ orderId, eventId });
      return fail ? Promise.reject(new Error('disk full')) : Promise.resolve();
    },
  };
  return { calls, commands };
}

describe('what a tap marks that no earlier tap took (#1762, skeptic rounds 2 and 3)', () => {
  it('a second tap on the same dishes marks nothing', () => {
    const taken = new Set(TARGETS.flatMap(servedIds));
    expect(untakenTargets(TARGETS, taken)).toEqual([]);
  });

  it('a ticket that turned ready during the first tap’s Deshacer is marked, its order whole', () => {
    const taken = new Set(servedIds({ orderId: 'o1', lineIds: ['l1'] }));
    const now = [{ orderId: 'o1', lineIds: ['l1', 'l3'] }, ...TARGETS.slice(1)];
    expect(untakenTargets(now, taken)).toEqual(now);
    // Only the order with something new: the other's mark is not made again.
    expect(untakenTargets(TARGETS, new Set(['l1']))).toEqual(TARGETS.slice(1));
  });

  it('a REHACER not taken yet is marked with its dish', () => {
    expect(untakenTargets(TARGETS.slice(1), new Set(['l2']))).toEqual(TARGETS.slice(1));
  });

  it('nothing taken: every target as it was', () => {
    expect(untakenTargets(TARGETS, new Set())).toEqual(TARGETS);
  });
});

describe('the served taps written down (#1762)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-27T20:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is written at the tap with its tapper, time and event ids, which the save uses', async () => {
    const { kept, keep } = keeper();
    const ana = person();
    const queue = createServeQueue(() => undefined, 5_000, Date.now, keep, 'page-1');
    await queue.hold(TARGETS, ana.commands, 'ana');
    const [mark] = [...kept.values()];
    expect(mark).toMatchObject({
      page: 'page-1',
      by: 'ana',
      tappedAt: Date.parse('2026-12-27T20:00:00Z'),
      targets: [
        { orderId: 'o1', lineIds: ['l1'] },
        { orderId: 'o2', lineIds: ['l2'], remakeIds: ['r2'] },
      ],
    });
    const ids = mark?.targets.map((t) => t.eventId) ?? [];
    expect(new Set(ids).size).toBe(2);
    expect(ana.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ana.calls).toEqual([
      { orderId: 'o1', eventId: ids[0] },
      { orderId: 'o2', eventId: ids[1] },
    ]);
    expect(kept.size).toBe(0);
  });

  it('"Deshacer" drops the record with the tap', async () => {
    const { kept, keep } = keeper();
    const ana = person();
    const queue = createServeQueue(() => undefined, 5_000, Date.now, keep, 'page-1');
    const key = await queue.hold(TARGETS, ana.commands, 'ana');
    expect(kept.size).toBe(1);
    expect(await queue.undo(key)).toBe(true);
    expect(kept.size).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ana.calls).toEqual([]);
  });

  it('"Deshacer" is done only once the record is struck out (skeptic round 2)', async () => {
    let struck: () => void = () => undefined;
    const slow: ServeKeep = {
      put: () => Promise.resolve(),
      drop: () =>
        new Promise<void>((resolve) => {
          struck = resolve;
        }),
    };
    const queue = createServeQueue(() => undefined, 5_000, Date.now, slow, 'page-1');
    const key = await queue.hold(TARGETS, person().commands, 'ana');
    let done = false;
    const undoing = Promise.resolve(queue.undo(key)).then((ok) => {
      done = true;
      return ok;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    struck();
    expect(await undoing).toBe(true);
  });

  it('a record it cannot strike out is saved now and "Deshacer" refused', async () => {
    const stuck: ServeKeep = {
      put: () => Promise.resolve(),
      drop: () => Promise.reject(new Error('disk')),
    };
    const ana = person();
    const queue = createServeQueue(() => undefined, 5_000, Date.now, stuck, 'page-1');
    const key = await queue.hold(TARGETS, ana.commands, 'ana');
    expect(await queue.undo(key)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(ana.calls.map((c) => c.orderId)).toEqual(['o1', 'o2']);
  });

  it('a failed save drops the record too (the error shows), and so does leaving the floor', async () => {
    const { kept, keep } = keeper();
    const failed: string[] = [];
    const queue = createServeQueue(
      (_, targets) => failed.push(...targets.map((t) => t.orderId)),
      5_000,
      Date.now,
      keep,
      'page-1',
    );
    await queue.hold(TARGETS, person(true).commands, 'ana');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(failed).toEqual(['o1', 'o2']);
    expect(kept.size).toBe(0);
    await queue.hold(TARGETS, person().commands, 'ana');
    queue.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(kept.size).toBe(0);
  });

  it('writes nothing down without the tapper', async () => {
    const { kept, keep } = keeper();
    const queue = createServeQueue(() => undefined, 5_000, Date.now, keep, 'page-1');
    await queue.hold(TARGETS, person().commands);
    expect(kept.size).toBe(0);
  });

  it('a tap it cannot write down is still held and saved, as before #1762', async () => {
    const refused: ServeKeep = {
      put: () => Promise.reject(new Error('not_saved')),
      drop: () => Promise.reject(new Error('never called')),
    };
    const ana = person();
    const queue = createServeQueue(() => undefined, 5_000, Date.now, refused, 'page-1');
    const key = await queue.hold(TARGETS, ana.commands, 'ana');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ana.calls.map((c) => c.orderId)).toEqual(['o1', 'o2']);
    expect(await queue.undo(key)).toBe(false);
  });

  it('the floor leaving while a tap is written down saves it once written', async () => {
    let written: () => void = () => undefined;
    const slow: ServeKeep = {
      put: () =>
        new Promise<void>((resolve) => {
          written = resolve;
        }),
      drop: () => Promise.resolve(),
    };
    const ana = person();
    const queue = createServeQueue(() => undefined, 5_000, Date.now, slow, 'page-1');
    const holding = queue.hold(TARGETS, ana.commands, 'ana');
    queue.flush();
    written();
    await holding;
    await vi.advanceTimersByTimeAsync(0);
    expect(ana.calls.map((c) => c.orderId)).toEqual(['o1', 'o2']);
  });
});
