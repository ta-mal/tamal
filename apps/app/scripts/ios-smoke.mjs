// End-to-end check of the iOS app in a simulator, with no person and no printer: the same run
// as desktop-smoke.mjs, on the phone's own SQLite (the Capacitor plugin).
//
//   VITE_SELFTEST_PRINTER=127.0.0.1:9100 pnpm --filter @tamal/app build
//   pnpm --filter @tamal/app exec cap sync ios
//   xcodebuild build -project apps/app/ios/App/App.xcodeproj -scheme App -configuration Debug \
//     -destination 'generic/platform=iOS Simulator' -derivedDataPath build/ios \
//     CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO DEVELOPMENT_TEAM=
//   TAMAL_IOS_SIGNED=1 node apps/app/scripts/ios-smoke.mjs build/ios/Build/Products/Debug-iphonesimulator/App.app
//
// (`CODE_SIGN_IDENTITY=-` signs the app "to run locally", with no team. A build made with
// CODE_SIGNING_ALLOWED=NO also runs, but has no Keychain: leave TAMAL_IOS_SIGNED out for it.)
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
// After each ticket the app also holds a conversation with the printer (printing/selfTest.ts),
// as in desktop-smoke.mjs: the fake printer answers like a real one, and the run only passes
// when the app says it heard the printer confirm the job, through the plugin's native code.
//
// Options: TAMAL_SIMULATOR=<device name or id> (default: the first available iPad).
// Run from the repo root after `uv sync --all-packages`.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkDatabase, ordersOnServer } from './check-database.mjs';

const APP_ID = 'mx.tamal.app';
const API_PORT = Number(process.env.TAMAL_API_PORT ?? 8600);
const API = `http://127.0.0.1:${API_PORT}`;
const PRINTER_PORT = Number(process.env.TAMAL_PRINTER_PORT ?? 9100);
// Set when the app under test was signed (a build from Xcode with a team): then its Keychain
// must work, and the run fails if it does not.
const SIGNED = process.env.TAMAL_IOS_SIGNED === '1';
// How long a launch may take to print its ticket. On a Mac it is a few seconds. On a hosted
// machine the simulator has only just booted and the app's first request can come more than
// two minutes after the launch, so the limit is what the slowest of those needs, not what a
// healthy run takes. The job's own limit (app-builds.yml) is what stops a run that hangs.
const TICKET_MS = 8 * 60_000;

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
async function checkConversation(count, label) {
  const deadline = Date.now() + 60_000;
  while (verdicts.length < count) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`No verdict number ${count} after 60 s.`);
    await Promise.race([new Promise((resolve) => waiting.push(resolve)), sleep(left)]);
  }
  const verdict = verdicts[count - 1];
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
  await nextJob(1, TICKET_MS);
  console.log(`ok  online: a ticket arrived: ${dishes(jobs[0])}`);
  await checkConversation(1, 'online');
  // The Keychain of the simulator, through the plugin's Swift. A build that was not signed
  // at all (CODE_SIGNING_ALLOWED=NO) has no Keychain of its own and says so: that is
  // reported, not failed. The hardware check H14 does it on a real device.
  await checkSecureStore(1, 'online', { kept: false, required: SIGNED });

  // ---- killed while writing ----
  // After the ticket and the conversation the app saves orders without pause for ten seconds.
  await sleep(1500 + Math.random() * 2500);
  const pid = appPid(device.udid);
  if (pid === null) throw new Error('The app had already stopped by itself.');
  process.kill(pid, 'SIGKILL');
  await sleep(1000);
  // The push loop sends each change as it is saved (#143): every order made on the device is
  // either still waiting in its outbox or already on the server. None is in neither.
  checkDatabase(
    databaseFile(device.udid),
    snapshot,
    await ordersOnServer(API, me.locations[0].id, snapshot.cursor),
  );

  // ---- offline: no server, the database the kill left, still prints ----
  // Stopped at once, not asked to: a server that is asked waits for its open connections,
  // and the check below would be one of them.
  const gone = new Promise((resolve) => api.once('exit', resolve));
  api.kill('SIGKILL');
  await Promise.race([gone, sleep(5000)]);
  for (let i = 0; i < 20 && (await apiAnswers()); i++) await sleep(250);
  if (await apiAnswers()) throw new Error('The mock API is still answering.');
  simctl('launch', device.udid, APP_ID);
  await nextJob(2, TICKET_MS);
  await checkConversation(2, 'offline');
  await checkSecureStore(2, 'offline', { kept: true, required: SIGNED });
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
