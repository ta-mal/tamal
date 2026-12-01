// End-to-end check of a desktop build, with no person and no printer.
//
//   node apps/app/scripts/desktop-smoke.mjs <path to the app binary>
//
// The binary must be a "self-test" build (VITE_SELFTEST_PRINTER=127.0.0.1:9100), which saves a
// test order and prints it by itself on start. The script plays the server and the printer:
//
//   1. starts the mock API and a fake printer (a TCP listener on port 9100),
//   2. runs the app and waits for a ticket to arrive: the app fetched the snapshot, stored it
//      in SQLite and printed through the native socket,
//   3. opens the app's database file and compares it with what the API serves,
//   4. stops the API, runs the app again and waits for a second ticket: with no server, the
//      app still starts from its local database and still prints.
//
// Run from the repo root after `uv sync --all-packages`.
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

const APP_ID = 'mx.tamal.app';
const API = 'http://127.0.0.1:8600';
const PRINTER_PORT = 9100;

const binary = process.argv[2];
if (!binary || !existsSync(binary)) {
  console.error(`Usage: node desktop-smoke.mjs <app binary>. Not found: ${binary}`);
  process.exit(2);
}

const isWindows = process.platform === 'win32';
const dataDir = isWindows
  ? path.join(process.env.APPDATA ?? '', APP_ID)
  : path.join(os.homedir(), 'Library', 'Application Support', APP_ID);
const dbPath = path.join(dataDir, 'tamal.db');
const python = isWindows
  ? path.join('.venv', 'Scripts', 'python.exe')
  : path.join('.venv', 'bin', 'python');

const children = new Set();
function run(command, args) {
  const child = spawn(command, args, { stdio: 'inherit' });
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}
async function stop(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([exited, sleep(5000)]);
}

// ---- the fake printer -------------------------------------------------------------------
const jobs = [];
const waiting = [];
const printer = createServer((socket) => {
  const chunks = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  // A client that hangs up early is not this script's problem; the missing ticket will be.
  socket.on('error', () => undefined);
  socket.on('end', () => {
    jobs.push(Buffer.concat(chunks));
    for (const resolve of waiting.splice(0)) resolve();
  });
});
async function nextJob(count, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (jobs.length < count) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`No ticket number ${count} after ${timeoutMs / 1000} s.`);
    await Promise.race([new Promise((resolve) => waiting.push(resolve)), sleep(left)]);
  }
  return jobs[count - 1];
}

function checkTicket(job, label) {
  const text = job.toString('latin1');
  const problems = [];
  if (!(job[0] === 0x1b && job[1] === 0x40)) problems.push('does not start with ESC @');
  if (!job.subarray(-4).equals(Buffer.from([0x1d, 0x56, 0x42, 0x00])))
    problems.push('does not end with a cut');
  if (!text.includes('Folio PRUEBA')) problems.push('has no folio line');
  if (!/\d+ x \w+/.test(text)) problems.push('has no dish line');
  if (problems.length > 0) throw new Error(`${label}: the ticket ${problems.join(', ')}.`);
  console.log(`ok  ${label}: ${job.length} bytes, starts with a reset, ends with a cut`);
}

async function apiAnswers() {
  try {
    return (await fetch(`${API}/v1/me`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

async function main() {
  // A clean start: no database left by an earlier run.
  rmSync(dataDir, { recursive: true, force: true });
  await new Promise((resolve) => printer.listen(PRINTER_PORT, '127.0.0.1', resolve));

  const api = run(python, ['-m', 'uvicorn', 'tamal_mock_api.app:app', '--port', '8600']);
  for (let i = 0; i < 60 && !(await apiAnswers()); i++) await sleep(500);
  if (!(await apiAnswers())) throw new Error('The mock API did not start.');
  const me = await (await fetch(`${API}/v1/me`)).json();
  const snapshot = await (
    await fetch(`${API}/v1/pos/snapshot?location_id=${me.locations[0].id}`)
  ).json();
  const expectedItems = snapshot.menu_items.filter((item) => item.is_active).length;

  // ---- online: fetch, store, print ----
  let app = run(binary, []);
  checkTicket(await nextJob(1, 120_000), 'online');
  await sleep(1000);
  await stop(app);

  const database = new DatabaseSync(dbPath, { readOnly: true });
  const count = (sql) => database.prepare(sql).get().n;
  const items = count('SELECT COUNT(*) AS n FROM menu_item');
  const draft = count('SELECT COUNT(*) AS n FROM draft_line');
  const fetched = database.prepare(`SELECT value FROM meta WHERE key = 'fetched_at'`).get();
  database.close();
  if (items !== expectedItems)
    throw new Error(`The database has ${items} dishes, the API serves ${expectedItems}.`);
  if (draft !== 3) throw new Error(`The test order has ${draft} lines, expected 3.`);
  if (!fetched) throw new Error('The database has no fetched_at.');
  console.log(`ok  database: ${items} dishes and ${draft} order lines in ${dbPath}`);

  // ---- offline: no server, same data, still prints ----
  await stop(api);
  for (let i = 0; i < 20 && (await apiAnswers()); i++) await sleep(250);
  if (await apiAnswers()) throw new Error('The mock API is still answering.');
  app = run(binary, []);
  checkTicket(await nextJob(2, 120_000), 'offline');
  const dishes = (job) => job.toString('latin1').match(/\d+ x [^\n]+/g);
  if (JSON.stringify(dishes(jobs[0])) !== JSON.stringify(dishes(jobs[1])))
    throw new Error('The offline ticket does not list the dishes saved while online.');
  console.log(`ok  offline: same order printed from the local database: ${dishes(jobs[1])}`);
  await stop(app);
}

let failed = false;
try {
  await main();
  console.log('Desktop smoke test passed.');
} catch (error) {
  failed = true;
  console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
} finally {
  for (const child of [...children]) await stop(child);
  printer.close();
}
process.exit(failed ? 1 : 0);
