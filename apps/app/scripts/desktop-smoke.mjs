// End-to-end check of a desktop build, with no person and no printer.
//
//   node apps/app/scripts/desktop-smoke.mjs <path to the app binary>
//
// The binary must be a "self-test" build (VITE_SELFTEST_PRINTER=127.0.0.1:9100), which saves a
// test order and prints it by itself on start, and then keeps writing orders without pause.
// The script plays the server and the printer:
//
//   1. starts the mock API and a fake printer (a TCP listener on port 9100),
//   2. runs the app and waits for a ticket to arrive: the app took the snapshot, stored it in
//      SQLite, saved a test order through the write layer and printed through the native
//      socket,
//   3. kills the app, with no warning, while it is writing,
//   4. opens the app's database file: SQLite must find it whole, every order must be a whole
//      document with its row in the outbox, and the menu must be what the API serves,
//   5. stops the API, runs the app again and waits for a second ticket: with no server, the
//      app still starts from the database the kill left and prints the same order.
//
// After each ticket the app also holds a conversation with the printer (printing/selfTest.ts):
// it asks for its state, prints a page and waits for the printer to confirm it. The fake
// printer here answers like a real one, and the app then prints what it concluded. The run
// only passes when that says "printed": the app heard the printer through its native code.
//
// Run from the repo root after `uv sync --all-packages`.
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkDatabase, ordersOnServer } from './check-database.mjs';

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
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([exited, sleep(5000)]);
  // Asked nicely and still there (a server waiting for an open connection to close): now.
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await Promise.race([exited, sleep(5000)]);
  }
}
/** No chance to finish what it was doing: SIGKILL, or TerminateProcess on Windows. */
async function kill(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new Error('The app had already stopped by itself.');
  }
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await Promise.race([exited, sleep(5000)]);
}

// ---- the fake printer -------------------------------------------------------------------
// It answers the two questions the app asks, like an ESC/POS printer: DLE EOT n (how are you:
// one byte, 0x12 = ready) and GS r 1 after a job (are you done: one byte, 0x00).
const jobs = [];
const verdicts = [];
// What the app said about the system's protected store, where the device credential of a
// paired POS is kept (#141; `src/pairing/selfTest.ts`): one line per run of the app.
const stores = [];
const waiting = [];
const printer = createServer((socket) => {
  const printed = [];
  socket.on('data', (chunk) => {
    for (let i = 0; i < chunk.length; i++) {
      if (chunk[i] === 0x10 && chunk[i + 1] === 0x04 && i + 2 < chunk.length) {
        socket.write(Buffer.from([0x12]));
        i += 2;
      } else if (chunk[i] === 0x1d && chunk[i + 1] === 0x72 && chunk[i + 2] === 0x01) {
        socket.write(Buffer.from([0x00]));
        i += 2;
      } else {
        printed.push(chunk[i]);
      }
    }
  });
  // A client that hangs up early is not this script's problem; the missing ticket will be.
  socket.on('error', () => undefined);
  socket.on('close', () => {
    const job = Buffer.from(printed);
    const text = job.toString('latin1');
    // The ticket of the test order, the verdict of the conversation, or the page in between.
    if (text.includes('Folio PRUEBA')) jobs.push(job);
    else if (text.includes('CONVERSACION')) verdicts.push(text);
    else if (text.includes('ALMACEN SEGURO')) stores.push(text);
    for (const resolve of waiting.splice(0)) resolve();
  });
});
async function nextVerdict(count, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (verdicts.length < count) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`No verdict number ${count} after ${timeoutMs / 1000} s.`);
    await Promise.race([new Promise((resolve) => waiting.push(resolve)), sleep(left)]);
  }
  return verdicts[count - 1];
}
async function checkConversation(count, label) {
  const verdict = await nextVerdict(count, 60_000);
  if (!verdict.includes('CONVERSACION: printed')) {
    throw new Error(
      `${label}: the app did not hear the printer confirm the job: ${verdict.trim()}`,
    );
  }
  console.log(`ok  ${label}: asked the printer for its state and heard it confirm the job`);
}
/**
 * The app saved a value in the system's protected store and read it back, through the same
 * native code the device credential uses. `kept`: the value of the run before this one was
 * still there, which is the whole point of a credential.
 */
async function checkSecureStore(count, label, { kept, required }) {
  const deadline = Date.now() + 60_000;
  while (stores.length < count) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`No word about the protected store (${count}) after 60 s.`);
    await Promise.race([new Promise((resolve) => waiting.push(resolve)), sleep(left)]);
  }
  // The page wraps a long line: everything from the words on, as one line of plain text.
  const page = stores[count - 1];
  const verdict = page
    .slice(page.indexOf('ALMACEN SEGURO'))
    .replace(/[^\x20-\x7e]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const ok = verdict.includes(kept ? ': ok, kept across a restart' : ': ok');
  if (!ok && required) throw new Error(`${label}: the protected store did not work: ${verdict}`);
  console.log(`${ok ? 'ok ' : 'note'} ${label}: ${verdict}`);
}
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
  // ---- online: take the snapshot, save a test order, print ----
  let app = run(binary, []);
  checkTicket(await nextJob(1, 120_000), 'online');
  await checkConversation(1, 'online');
  // The login Keychain on a Mac, the Credential Manager on Windows.
  await checkSecureStore(1, 'online', { kept: false, required: true });

  // ---- killed while writing ----
  // After the ticket and the conversation the app saves orders without pause for ten seconds.
  // Somewhere in there:
  await sleep(1500 + Math.random() * 2500);
  await kill(app);
  await sleep(500);
  // The push loop sends each change as it is saved (#143): every order made on the device is
  // either still waiting in its outbox or already on the server. None is in neither.
  checkDatabase(dbPath, snapshot, await ordersOnServer(API, me.locations[0].id, snapshot.cursor));

  // ---- offline: no server, same data, still prints ----
  await stop(api);
  for (let i = 0; i < 20 && (await apiAnswers()); i++) await sleep(250);
  if (await apiAnswers()) throw new Error('The mock API is still answering.');
  app = run(binary, []);
  checkTicket(await nextJob(2, 120_000), 'offline');
  await checkConversation(2, 'offline');
  // The process was killed in between: what it saved before is still in the system's store.
  await checkSecureStore(2, 'offline', { kept: true, required: true });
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
