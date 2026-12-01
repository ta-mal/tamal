import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Order, Shift } from '@tamal/api-client';
import { afterAll, describe, expect, it } from 'vitest';
import { bigSnapshot, DAY, sellTheDay } from './day.testing';
import { fromServer, id, pullOf, STAFF, T0, testStore, type TestStore } from './fixtures.testing';
import { q } from './index';

/**
 * A day of service on one device, measured: 150 dishes, 400 orders, 3,000 lines.
 *
 * The device in this test is the machine that runs it, with SQLite's own engine on a real
 * file (the desktop driver's settings: write-ahead log, every commit flushed to disk), so the
 * numbers are those of the logic and of SQLite, without a webview or a bridge to a native
 * side. They are printed, and held to limits loose enough for a shared CI machine: what this
 * guards is a change that makes a tap cost ten times more, not a millisecond.
 *
 * The same day in a real browser, on a slowed-down processor: `e2e/bench` (`pnpm --filter
 * @tamal/app bench`). On a real tablet: the checklist in docs/tamal/06-local-data.md.
 */

const dir = mkdtempSync(path.join(os.tmpdir(), 'tamal-perf-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Timing {
  median: number;
  p95: number;
  worst: number;
}

async function timed(times: number, work: (n: number) => Promise<unknown>): Promise<Timing> {
  const samples: number[] = [];
  for (let n = 0; n < times; n += 1) {
    const started = performance.now();
    await work(n);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  const at = (fraction: number) =>
    samples[Math.min(samples.length - 1, Math.floor(samples.length * fraction))] ?? 0;
  return { median: at(0.5), p95: at(0.95), worst: samples.at(-1) ?? 0 };
}

const ms = (value: number): string => `${value.toFixed(2)} ms`;
const show = (what: string, timing: Timing): string =>
  `${what.padEnd(46)} median ${ms(timing.median).padStart(9)}   p95 ${ms(timing.p95).padStart(9)}   worst ${ms(timing.worst).padStart(9)}`;

describe('a day of service on one device', () => {
  let device: TestStore;
  let day: Order[] = [];
  let shifts: Shift[] = [];
  const report: string[] = [];

  it('sells the day on a second device, as the write layer does it', async () => {
    const other = testStore();
    await other.local.incoming.snapshot(bigSnapshot());
    await other.local.device.pair('C');
    const started = performance.now();
    day = await sellTheDay(other.local, other.clock, T0 - 10 * 3_600_000);
    const took = performance.now() - started;
    const lines = day.reduce((sum, order) => sum + (order.lines?.length ?? 0), 0);
    expect(day).toHaveLength(DAY.orders);
    expect(lines).toBe(DAY.lines);
    expect(day.filter((order) => order.status === 'open')).toHaveLength(DAY.open);
    expect((await other.local.check()).problems).toEqual([]);
    shifts = [...(await other.local.read(q.openShifts()))];
    report.push(
      `the day, in memory: ${DAY.orders} orders, ${lines} lines, ${ms(took)} in all (${ms(took / (lines + 3 * DAY.orders))} per command)`,
    );
  }, 120_000);

  it('takes the snapshot and pulls the whole day, page by page', async () => {
    device = testStore(path.join(dir, 'tamal.db'));
    const snapshot = bigSnapshot();
    const startedSnapshot = performance.now();
    await device.local.incoming.snapshot(snapshot);
    const snapshotMs = performance.now() - startedSnapshot;
    await device.local.device.pair('B');

    const pages: Order[][] = [];
    for (let start = 0; start < day.length; start += 100) {
      pages.push(day.slice(start, start + 100).map(fromServer));
    }
    await device.local.incoming.pull(pullOf('99', { shifts: shifts.map(fromServer) }));
    const pull = await timed(pages.length, (n) =>
      device.local.incoming.pull(pullOf(String(100 + n), { orders: pages[n] ?? [] })),
    );
    expect((await device.local.read(q.counts())).orders).toBe(DAY.orders);
    report.push(
      `snapshot (${DAY.items} dishes, ${DAY.tables} tables), one transaction: ${ms(snapshotMs)}`,
    );
    report.push(show('pull: one page of 100 orders', pull));
    expect(snapshotMs).toBeLessThan(1000);
    expect(pull.p95).toBeLessThan(1500);
  }, 120_000);

  it('reads what a screen asks for', async () => {
    const { local } = device;
    const open = await local.read(q.openOrders());
    const sample = open[0]?.id ?? '';
    const shift = (await local.read(q.openShifts()))[0];
    const reads: [string, Timing, number][] = [
      [
        'read: the floor (60 tables, 30 open orders)',
        await timed(200, () => local.read(q.floor())),
        100,
      ],
      ['read: one order with its lines', await timed(500, () => local.read(q.order(sample))), 20],
      ['read: the menu (150 dishes, modifiers)', await timed(200, () => local.read(q.menu())), 100],
      [
        'read: every order of the day (400, whole)',
        await timed(30, () => local.read(q.orders())),
        1000,
      ],
      [
        "read: a shift's cash (370 payments)",
        await timed(200, () => local.read(q.shiftCash(shift?.id ?? ''))),
        100,
      ],
    ];
    for (const [what, timing, limit] of reads) {
      report.push(show(what, timing));
      expect(timing.p95, what).toBeLessThan(limit);
    }
    expect(open).toHaveLength(DAY.open);
  }, 120_000);

  it('writes what a waiter taps, each tap flushed to the disk', async () => {
    const { local, clock } = device;
    clock.now = T0;
    const pos = local.actingAs(STAFF[0]);
    const order = await pos.openOrder({ channel: 'dine_in', tableId: id(24, 3) });
    // 200 dishes on one order: the first taps are on a small order, the last on a large one.
    const tap = await timed(200, (n) => {
      clock.now += 700;
      return pos.addLine(order.id, { menuItemId: id(22, (n * 11) % DAY.items) });
    });
    const openIt = await timed(50, () => {
      clock.now += 700;
      return pos.openOrder({ channel: 'counter' });
    });
    report.push(show('write: add a dish (tap to saved on disk)', tap));
    report.push(show('write: open an order', openIt));
    expect(tap.p95).toBeLessThan(100);
    expect(openIt.p95).toBeLessThan(100);
    expect((await local.read(q.order(order.id)))?.lines).toHaveLength(200);
  }, 120_000);

  it('ends whole, and says how much disk a day takes', async () => {
    const { local, db } = device;
    const check = await local.check();
    expect(check.problems).toEqual([]);
    expect(check.orders).toBe(DAY.orders + 51);
    const bytes = statSync(path.join(dir, 'tamal.db')).size;
    report.push(`on disk after the day: ${(bytes / 1_048_576).toFixed(1)} MB (${db.durability})`);
    console.log(
      `\nA day of service on ${os.cpus()[0]?.model ?? 'this machine'}, Node ${process.version}:\n  ${report.join('\n  ')}\n`,
    );
    expect(bytes).toBeLessThan(40 * 1_048_576);
  });
});
