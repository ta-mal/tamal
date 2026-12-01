import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Order } from '@tamal/api-client';
import { device, open } from '@tamal/pos-documents/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { fromServer, id, pullOf, snapshotOf, STAFF, T0, testStore } from './fixtures.testing';
import { q } from './index';

/**
 * Killing the app in the middle of a write, for real: a second process writes orders to a
 * database file as fast as it can and is killed (SIGKILL: no chance to tidy up) at a moment it
 * does not choose. What is left on the disk is then opened and checked. Several times over,
 * on the same file, with both of SQLite's journals: the write-ahead log of the desktop and iOS
 * drivers, and the rollback journal the browser and Android keep.
 *
 * What must hold after every kill:
 * - SQLite finds the file whole, and the app's own invariants hold (`local.check()`): every
 *   order is a whole document with its columns, its copied payments and its row in the
 *   outbox. No half of a transaction is ever there.
 * - Nothing that was confirmed is lost: every change the writer was told had been saved
 *   (it writes a line to a log, on the disk, after each one) is in the database.
 * - At most the one change that was being saved when the process died is missing, or there.
 *
 * This file is both sides: run with `TAMAL_KILL_WRITER` set, it is the process that writes.
 */

const WRITER = process.env.TAMAL_KILL_WRITER;
const [ANA] = STAFF;
const AGUA = id(3, 3);
const GRINGA = id(3, 2);

type Journal = 'wal' | 'delete';

// ---- the process that writes, and is killed -------------------------------------------------

describe.skipIf(WRITER === undefined)('the writer', () => {
  it('writes until it is killed', async () => {
    const [file = '', log = '', journal = 'wal'] = (WRITER ?? '').split('|');
    const acknowledged = (line: string): void => {
      appendFileSync(log, `${line}\n`);
    };
    // Who to kill: this very process, the one with the database open.
    writeFileSync(`${log}.pid`, String(process.pid));
    const { local, clock } = testStore(file, journal as Journal);
    if ((await local.read(q.status())).snapshotAt === null) {
      await local.incoming.snapshot(snapshotOf());
      await local.device.pair('K');
    }
    clock.now = Date.now();
    const pos = local.actingAs(ANA);
    let cursor = Number(await local.incoming.cursor());
    for (;;) {
      const order = await pos.openOrder({ channel: 'counter' });
      acknowledged(`order ${order.id} 0`);
      for (let line = 1; line <= 6; line += 1) {
        clock.now += 1;
        const after = await pos.addLine(order.id, { menuItemId: line % 2 === 0 ? AGUA : GRINGA });
        acknowledged(`order ${order.id} ${after.lines?.length ?? -1}`);
      }
      // A page of a pull lands in between, as it does in a service.
      cursor += 1;
      const theirs: Order = fromServer(open(device(2, T0), `X-${String(cursor)}`));
      await local.incoming.pull(pullOf(String(cursor), { orders: [theirs] }));
      acknowledged(`cursor ${String(cursor)} ${theirs.id}`);
    }
  }, 600_000);
});

// ---- the process that kills, and checks what is left ----------------------------------------

const APP_DIR = fileURLToPath(new URL('../..', import.meta.url));
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function linesOf(log: string): string[] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Starts the writer, lets it get going, and kills it without warning. */
async function runAndKill(file: string, log: string, journal: Journal): Promise<void> {
  const before = linesOf(log).length;
  rmSync(`${log}.pid`, { force: true });
  const child = spawn('pnpm', ['exec', 'vitest', 'run', 'src/local/kill.test.ts'], {
    cwd: APP_DIR,
    env: { ...process.env, TAMAL_KILL_WRITER: `${file}|${log}|${journal}` },
    stdio: 'ignore',
    // Its own process group: the kill takes the test runner and its workers together.
    detached: true,
  });
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => {
      resolve();
    }),
  );
  try {
    const deadline = Date.now() + 60_000;
    // Wait until it is really writing (it has confirmed a good number of changes) ...
    while (linesOf(log).length < before + 40) {
      if (child.exitCode !== null) throw new Error('The writer stopped by itself.');
      if (Date.now() > deadline) throw new Error('The writer never started writing.');
      await sleep(10);
    }
    // ... and then a moment more, of a length it cannot guess.
    await sleep(Math.random() * 25);
  } finally {
    // The process that holds the database first, with a signal it cannot catch: whatever it
    // was doing stops there. Then the test runner around it.
    const writer = existsSync(`${log}.pid`) ? Number(readFileSync(`${log}.pid`, 'utf8')) : 0;
    if (writer > 0 && alive(writer)) process.kill(writer, 'SIGKILL');
    if (child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
    await exited;
    // The app is opened again once the old one is really gone.
    for (let waited = 0; waited < 500 && writer > 0 && alive(writer); waited += 1) await sleep(10);
  }
}

async function whatIsLeft(file: string, log: string, journal: Journal) {
  const { local, db } = testStore(file, journal);
  try {
    const report = await local.check();
    const confirmed = new Map<string, number>();
    let cursor = 0;
    const pulled: string[] = [];
    for (const line of linesOf(log)) {
      const [what = '', a = '', b = ''] = line.split(' ');
      if (what === 'order') confirmed.set(a, Number(b));
      else {
        cursor = Number(a);
        pulled.push(b);
      }
    }
    const lost: string[] = [];
    const tooMany: string[] = [];
    for (const [orderId, lines] of confirmed) {
      const order = await local.read(q.order(orderId));
      const has = order?.lines?.length ?? -1;
      if (has < lines) lost.push(`${orderId}: ${has} of ${lines} lines`);
      // Only the change that was being saved when the process died can be ahead of the log.
      if (has > lines + 1) tooMany.push(`${orderId}: ${has} lines, ${lines} confirmed`);
    }
    for (const orderId of pulled) {
      if ((await local.read(q.order(orderId))) === null) lost.push(`pulled ${orderId}`);
    }
    const waiting = await db.query(`SELECT id, rev FROM outbox WHERE entity = 'order'`);
    const notWaiting = [...confirmed.keys()].filter(
      (orderId) => !waiting.some((row) => row.id === orderId),
    );
    return {
      report,
      lost,
      tooMany,
      notWaiting,
      confirmed: confirmed.size,
      cursorOnDisk: Number(await local.incoming.cursor()),
      cursorConfirmed: cursor,
    };
  } finally {
    db.close();
  }
}

describe.skipIf(WRITER !== undefined)('killed in the middle of a write', () => {
  it.each<[Journal, string]>([
    ['wal', 'the write-ahead log (desktop, iOS)'],
    ['delete', 'the rollback journal (browser, Android)'],
  ])(
    'journal %s: the database is whole and nothing confirmed is lost, kill after kill',
    async (journal) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'tamal-kill-'));
      dirs.push(dir);
      const file = path.join(dir, 'tamal.db');
      const log = path.join(dir, 'confirmed.log');
      let confirmed = 0;
      for (let kill = 1; kill <= 5; kill += 1) {
        await runAndKill(file, log, journal);
        const left = await whatIsLeft(file, log, journal);
        expect(left.report.problems, `after kill ${kill}`).toEqual([]);
        expect(left.lost, `confirmed and missing after kill ${kill}`).toEqual([]);
        expect(left.tooMany, `more than one change ahead after kill ${kill}`).toEqual([]);
        expect(left.notWaiting, `not in the outbox after kill ${kill}`).toEqual([]);
        // The cursor never runs ahead of its page by more than the one being saved, nor behind.
        expect(left.cursorOnDisk).toBeGreaterThanOrEqual(left.cursorConfirmed);
        expect(left.cursorOnDisk).toBeLessThanOrEqual(left.cursorConfirmed + 1);
        // Each run picked up the same file and added to it.
        expect(left.confirmed).toBeGreaterThan(confirmed);
        confirmed = left.confirmed;
      }
    },
    300_000,
  );
});
