import { expect, test } from '@playwright/test';
import type { LocalDb } from '../src/db/types';

/**
 * The browser driver's batch is ONE transaction (#675): `kill.test.ts` checks it on Node's
 * SQLite, this checks `wasm.worker.ts` itself, in the browser, through a page only the dev
 * server serves (`e2e/harness/local-db.html`).
 */

test('a failing statement in a batch leaves nothing of that batch behind', async ({ page }) => {
  // A build never serves the harness page; only the dev server this config starts does.
  test.skip(process.env.TAMAL_E2E_HARNESS !== '1' && process.env.TAMAL_E2E_BASE_URL !== undefined);
  await page.goto('/e2e/harness/local-db.html');
  const result = await page.evaluate(async () => {
    const db = await (window as unknown as { tamalTestDb: Promise<LocalDb> }).tamalTestDb;
    await db.batch([
      { sql: 'CREATE TABLE IF NOT EXISTS batch_check (id INTEGER PRIMARY KEY, note TEXT)' },
      { sql: 'DELETE FROM batch_check' },
    ]);
    let error = '';
    try {
      await db.batch([
        { sql: 'INSERT INTO batch_check (id, note) VALUES (1, ?)', params: ['first'] },
        { sql: 'INSERT INTO batch_check (id, note) VALUES (2, ?)', params: ['second'] },
        { sql: 'INSERT INTO batch_check (id, note) VALUES (1, ?)', params: ['the same id'] },
      ]);
    } catch (failed) {
      error = String(failed);
    }
    const rows = await db.query('SELECT id FROM batch_check');
    // A batch after the failed one works: no transaction was left open.
    await db.batch([{ sql: 'INSERT INTO batch_check (id) VALUES (3)' }]);
    const after = await db.query('SELECT id FROM batch_check');
    return { error, rows, after, engine: db.engine };
  });
  expect(result.error).toMatch(/UNIQUE/);
  expect(result.rows).toEqual([]);
  expect(result.after).toEqual([{ id: 3 }]);
  expect(result.engine).toContain('WebAssembly');
});
