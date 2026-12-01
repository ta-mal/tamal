// End-to-end check of the iOS app in a simulator, with no person and no printer: the same run
// as desktop-smoke.mjs, on the phone's own SQLite (the Capacitor plugin).
//
//   VITE_SELFTEST_PRINTER=127.0.0.1:9100 pnpm --filter @tamal/app build
//   pnpm --filter @tamal/app exec cap sync ios
//   xcodebuild build -project apps/app/ios/App/App.xcodeproj -scheme App -configuration Debug \
//     -destination 'generic/platform=iOS Simulator' -derivedDataPath build/ios CODE_SIGNING_ALLOWED=NO
//   node apps/app/scripts/ios-smoke.mjs build/ios/Build/Products/Debug-iphonesimulator/App.app
//
// It needs a Mac with Xcode. A simulator shares the Mac's network, so the app reaches the mock
// API and the fake printer on 127.0.0.1. What it does:
//
//   1. starts the mock API and a fake printer, boots a simulator, installs the app clean,
//   2. launches it and waits for a ticket: snapshot, SQLite, a test order through the write
//      layer, the native socket,
//   3. kills the app's process (SIGKILL) while it is writing,
//   4. opens the app's database file in the simulator's folder and checks it (check-database.mjs),
//   5. stops the API, launches the app again and waits for a second ticket with the same order.
//
// Options: TAMAL_SIMULATOR=<device name or id> (default: the first available iPad).
// Run from the repo root after `uv sync --all-packages`.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkDatabase } from './check-database.mjs';

const APP_ID = 'mx.tamal.app';
const API_PORT = Number(process.env.TAMAL_API_PORT ?? 8600);
const API = `http://127.0.0.1:${API_PORT}`;
const PRINTER_PORT = Number(process.env.TAMAL_PRINTER_PORT ?? 9100);

const app = process.argv[2];
if (!app || !existsSync(app)) {
  console.error(`Usage: node ios-smoke.mjs <path to App.app>. Not found: ${app}`);
  process.exit(2);
}

const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8' });

function pickDevice() {
  const wanted = process.env.TAMAL_SIMULATOR;
  const devices = Object.values(
    JSON.parse(simctl('list', 'devices', 'available', '--json')).devices,
  )
    .flat()
    .filter((device) => device.isAvailable);
  const device = wanted
    ? devices.find((each) => each.udid === wanted || each.name === wanted)
    : (devices.find((each) => each.name.startsWith('iPad')) ?? devices[0]);
  if (!device) throw new Error(`No simulator${wanted ? ` called ${wanted}` : ''} is available.`);
  return device;
}

// ---- the fake printer -------------------------------------------------------------------
const jobs = [];
const waiting = [];
const printer = createServer((socket) => {
  const chunks = [];
  socket.on('data', (chunk) => chunks.push(chunk));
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
const dishes = (job) => job.toString('latin1').match(/\d+ x [^\n]+/g);

async function apiAnswers() {
  try {
    return (await fetch(`${API}/v1/me`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

/** The process of the app inside the simulator, as the Mac sees it. */
function appPid(udid) {
  const line = simctl('spawn', udid, 'launchctl', 'list')
    .split('\n')
    .find((each) => each.includes(`UIKitApplication:${APP_ID}`));
  const pid = Number(line?.trim().split(/\s+/)[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function databaseFile(udid) {
  const container = simctl('get_app_container', udid, APP_ID, 'data').trim();
  const folder = path.join(container, 'Library', 'CapacitorDatabase');
  const file = readdirSync(folder).find((name) => name.endsWith('.db'));
  if (!file) throw new Error(`No database file in ${folder}.`);
  return path.join(folder, file);
}

let api;
let failed = false;
const device = pickDevice();
const wasBooted = device.state === 'Booted';
try {
  console.log(`Simulator: ${device.name} (${device.udid})`);
  await new Promise((resolve) => printer.listen(PRINTER_PORT, '127.0.0.1', resolve));
  api = spawn(
    path.join('.venv', 'bin', 'python'),
    ['-m', 'uvicorn', 'tamal_mock_api.app:app', '--port', String(API_PORT)],
    { stdio: 'inherit' },
  );
  for (let i = 0; i < 60 && !(await apiAnswers()); i++) await sleep(500);
  if (!(await apiAnswers())) throw new Error('The mock API did not start.');
  const me = await (await fetch(`${API}/v1/me`)).json();
  const snapshot = await (
    await fetch(`${API}/v1/pos/snapshot?location_id=${me.locations[0].id}`)
  ).json();

  if (!wasBooted) simctl('boot', device.udid);
  simctl('bootstatus', device.udid, '-b');
  // A clean start: no app, so no database left by an earlier run.
  try {
    simctl('uninstall', device.udid, APP_ID);
  } catch {
    // It was not installed.
  }
  simctl('install', device.udid, app);

  // ---- online: take the snapshot, save a test order, print ----
  simctl('launch', device.udid, APP_ID);
  await nextJob(1, 180_000);
  console.log(`ok  online: a ticket arrived: ${dishes(jobs[0])}`);

  // ---- killed while writing ----
  await sleep(1500 + Math.random() * 2500);
  const pid = appPid(device.udid);
  if (pid === null) throw new Error('The app had already stopped by itself.');
  process.kill(pid, 'SIGKILL');
  await sleep(1000);
  checkDatabase(databaseFile(device.udid), snapshot);

  // ---- offline: no server, the database the kill left, still prints ----
  // Stopped at once, not asked to: a server that is asked waits for its open connections,
  // and the check below would be one of them.
  const gone = new Promise((resolve) => api.once('exit', resolve));
  api.kill('SIGKILL');
  await Promise.race([gone, sleep(5000)]);
  for (let i = 0; i < 20 && (await apiAnswers()); i++) await sleep(250);
  if (await apiAnswers()) throw new Error('The mock API is still answering.');
  simctl('launch', device.udid, APP_ID);
  await nextJob(2, 180_000);
  if (JSON.stringify(dishes(jobs[0])) !== JSON.stringify(dishes(jobs[1])))
    throw new Error('The offline ticket does not list the dishes saved while online.');
  console.log(`ok  offline: same order printed from the local database: ${dishes(jobs[1])}`);
  console.log('iOS smoke test passed.');
} catch (error) {
  failed = true;
  console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
} finally {
  try {
    simctl('terminate', device.udid, APP_ID);
  } catch {
    // It was not running.
  }
  // Leave the Mac as it was found: a simulator this script started is stopped again.
  if (!wasBooted) {
    try {
      simctl('shutdown', device.udid);
    } catch {
      // It never came up.
    }
  }
  api?.kill();
  printer.close();
}
process.exit(failed ? 1 : 0);
