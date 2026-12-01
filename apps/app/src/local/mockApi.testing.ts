import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/**
 * For the tests that talk to the real mock API (`apps/mock-api`) over HTTP: starts one with
 * uv on a free port, with nothing in it but the demo, and stops it.
 *
 * To use one that already runs: `TAMAL_MOCK_API_URL=http://127.0.0.1:8600`. Without uv the
 * tests are skipped on a developer's machine. In CI that is an error, so CI can never skip
 * them quietly.
 */

const REPO_DIR = fileURLToPath(new URL('../../../..', import.meta.url));
const RUNNING_MOCK = process.env.TAMAL_MOCK_API_URL;

export const canStartMockApi =
  RUNNING_MOCK !== undefined || spawnSync('uv', ['--version']).status === 0;
if (!canStartMockApi && process.env.CI) {
  throw new Error('uv is not installed: the app cannot be tested against the mock API.');
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('No free port.'));
      });
    });
  });
}

export interface MockApi {
  url: string;
  stop: () => void;
}

export async function startMockApi(): Promise<MockApi> {
  if (RUNNING_MOCK !== undefined) return { url: RUNNING_MOCK, stop: () => undefined };
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let log = '';
  const mock: ChildProcess = spawn(
    'uv',
    ['run', '--frozen', '--package', 'tamal-mock-api', 'uvicorn', 'tamal_mock_api.app:app'].concat([
      '--port',
      String(port),
      '--log-level',
      'warning',
    ]),
    // Its own process group, so stopping it also stops the Python that uv started.
    { cwd: REPO_DIR, stdio: ['ignore', 'ignore', 'pipe'], detached: true },
  );
  mock.stderr?.on('data', (chunk: Buffer) => {
    log += chunk.toString();
  });
  const stop = () => {
    if (mock.pid === undefined) return;
    try {
      process.kill(-mock.pid, 'SIGKILL');
    } catch {
      mock.kill('SIGKILL');
    }
  };
  for (let attempt = 0; attempt < 600; attempt++) {
    if (mock.exitCode !== null) throw new Error(`The mock API did not start:\n${log}`);
    const up = await fetch(`${url}/healthz`).then(
      (response) => response.ok,
      () => false,
    );
    if (up) return { url, stop };
    await sleep(100);
  }
  stop();
  throw new Error(`The mock API did not answer in a minute:\n${log}`);
}
