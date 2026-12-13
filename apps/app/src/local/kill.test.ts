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
import { centavos, type MenuItem } from '@tamal/api-client';
import { afterAll, describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot, readHeld } from './apply';
import { item, pullOf, snapshotOf } from './fixtures.testing';

/**
 * Killing the app in the middle of a pull, for real (#142: "killing the app during a pull does
 * not corrupt the local database"). A second process applies pull pages to a database file as
 * fast as it can and is killed with SIGKILL (no chance to tidy up) at a moment it does not
 * choose. What is left on the disk is then opened and checked, several times over on the same
 * file, with both of SQLite's journals: the rollback journal the browser keeps, and the
 * write-ahead log the native shells will use.
 *
 * Page N sets the price of every one of 200 items to N centavos and the cursor to N. What must
 * hold after every kill:
 * - SQLite finds the file whole (`PRAGMA integrity_check`).
 * - Every item has the price of the cursor on the disk: a page is there whole with its cursor,
 *   or not at all. Never half a page, never a page without its cursor.
 * - Nothing confirmed is lost: the cursor is at least the last page the writer was told had been
 *   saved (it logs each to a file after the write returns), and at most one past it.
 *
 * This file is both sides: run with `TAMAL_KILL_WRITER` set, it is the process that writes.
 */

const WRITER = process.env.TAMAL_KILL_WRITER;
const ITEMS = 200;
type Journal = 'wal' | 'delete';

function pageItems(price: number): MenuItem[] {
  return Array.from({ length: ITEMS }, (_, n) =>
    item(1000 + n, `Platillo ${String(n)}`, price, {
      name: `Platillo ${String(n)} ${'x'.repeat(200)}`,
    }),
  );
}

// ---- the process that writes, and is killed -------------------------------------------------

describe.skipIf(WRITER === undefined)('the writer', () => {
  it('pulls until it is killed', async () => {
    const [file = '', log = '', journal = 'wal'] = (WRITER ?? '').split('|');
    writeFileSync(`${log}.pid`, String(process.pid));
    const db = openTestDb(file, journal as Journal);
    await migrate(db);
    if ((await readHeld(db)) === null) {
      await applySnapshot(db, snapshotOf({ cursor: '1', menu_items: pageItems(1) }));
    }
    let cursor = Number((await readHeld(db))?.cursor);
    for (;;) {
      cursor += 1;
      await applyPull(db, pullOf(String(cursor), { menu_items: { upserts: pageItems(cursor) } }));
      appendFileSync(log, `${String(cursor)}\n`);
    }
  }, 600_000);
});

// ---- the process that kills, and checks what is left ----------------------------------------

const APP_DIR = fileURLToPath(new URL('../..', import.meta.url));
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function confirmed(log: string): number[] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number) : [];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function runAndKill(file: string, log: string, journal: Journal): Promise<void> {
  const before = confirmed(log).length;
  rmSync(`${log}.pid`, { force: true });
  const child = spawn('pnpm', ['exec', 'vitest', 'run', 'src/local/kill.test.ts'], {
    cwd: APP_DIR,
    env: { ...process.env, TAMAL_KILL_WRITER: `${file}|${log}|${journal}` },
    stdio: 'ignore',
    // Its own process group: the kill takes the test runner and its workers together.
    detached: true,
  });
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve();
    });
  });
  try {
    const deadline = Date.now() + 60_000;
    while (confirmed(log).length < before + 5) {
      if (child.exitCode !== null) throw new Error('The writer stopped by itself.');
      if (Date.now() > deadline) throw new Error('The writer never started writing.');
      await sleep(10);
    }
    await sleep(Math.random() * 25);
  } finally {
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
    for (let waited = 0; waited < 500 && writer > 0 && alive(writer); waited += 1) await sleep(10);
  }
}

describe.skipIf(WRITER !== undefined)('killed in the middle of a pull', () => {
  it.each<[Journal, string]>([
    ['delete', 'the rollback journal (browser)'],
    ['wal', 'the write-ahead log (native shells)'],
  ])(
    'journal %s: the file is whole, every page is there with its cursor or not at all',
    async (journal) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'tamal-kill-'));
      dirs.push(dir);
      const file = path.join(dir, 'tamal.db');
      const log = path.join(dir, 'confirmed.log');
      let last = 0;
      for (let kill = 1; kill <= 3; kill += 1) {
        await runAndKill(file, log, journal);
        const db = openTestDb(file, journal);
        try {
          const [check] = await db.query(`PRAGMA integrity_check`);
          expect(check?.integrity_check, `after kill ${String(kill)}`).toBe('ok');
          const cursor = Number((await readHeld(db))?.cursor);
          const prices = await db.query(`SELECT DISTINCT price FROM menu_item`);
          expect(prices, `half a page after kill ${String(kill)}`).toEqual([{ price: cursor }]);
          const [count] = await db.query(`SELECT COUNT(*) AS n FROM menu_item`);
          expect(count?.n).toBe(ITEMS);
          const told = confirmed(log).at(-1) ?? 0;
          expect(cursor, `confirmed and lost after kill ${String(kill)}`).toBeGreaterThanOrEqual(
            told,
          );
          expect(cursor).toBeLessThanOrEqual(told + 1);
          expect(cursor).toBeGreaterThan(last);
          last = cursor;
        } finally {
          db.close();
        }
      }
      expect(centavos(last)).toBeGreaterThan(1);
    },
    300_000,
  );
});
