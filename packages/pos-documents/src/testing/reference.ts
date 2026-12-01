/**
 * Asks the server's merge engine, in Python, from a test.
 *
 * It starts `packages/pos-documents/reference/server.py` once, with uv, and talks to it over
 * its stdin and stdout: one JSON request per line, one JSON answer per line, in the same
 * order. Without uv the tests that need it are skipped on a developer's machine. In CI that is
 * an error, so CI can never skip them quietly. The same arrangement as `@tamal/money`.
 */
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { CashMovement, Order, PushOutcome, Shift, SyncFlag } from '@tamal/api-client';

const REPO_DIR = fileURLToPath(new URL('../../../..', import.meta.url));
const SCRIPT = 'packages/pos-documents/reference/server.py';

export const canAskPython = spawnSync('uv', ['--version']).status === 0;
if (!canAskPython && process.env.CI) {
  throw new Error('uv is not installed: the merge rules cannot be compared with the server.');
}

/** The server refused the input: it does not pass the contract's models. */
export interface Refused {
  ok: false;
  error: string;
}
export type Answer<T> = ({ ok: true } & T) | Refused;

export interface Requests {
  order: { request: { order: Order }; answer: { order: Order } };
  merge: {
    request: { stored: Order | null; pushed: Order };
    answer: { outcome: PushOutcome; flags: SyncFlag[]; order: Order | null };
  };
  shift: { request: { shift: Shift }; answer: { shift: Shift } };
  merge_shift: {
    request: { stored: Shift | null; pushed: Shift };
    answer: { outcome: PushOutcome; shift: Shift | null };
  };
  cash_movement: {
    request: { cash_movement: CashMovement };
    answer: { cash_movement: CashMovement };
  };
  business_date: {
    request: { at: string; timezone: string; cutoff: string };
    answer: { date: string };
  };
}

export interface Reference {
  ask<Op extends keyof Requests>(
    op: Op,
    request: Requests[Op]['request'],
  ): Promise<Answer<Requests[Op]['answer']>>;
  stop(): void;
}

interface Waiting {
  resolve: (line: string) => void;
  reject: (reason: Error) => void;
}

export function startReference(): Reference {
  // The package of the mock API has everything the script imports (the contract and the POS
  // rules), and it is the one the JS job of CI installs.
  const python: ChildProcessWithoutNullStreams = spawn(
    'uv',
    ['run', '--frozen', '--package', 'tamal-mock-api', 'python', SCRIPT],
    { cwd: REPO_DIR, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const waiting: Waiting[] = [];
  let log = '';
  let stopped: Error | undefined;

  const fail = (reason: Error): void => {
    stopped = reason;
    for (const each of waiting.splice(0)) each.reject(reason);
  };
  python.stderr.on('data', (chunk: Buffer) => {
    log += chunk.toString();
  });
  python.on('error', (error) => {
    fail(new Error(`The Python reference did not start: ${error.message}`));
  });
  python.on('close', (code) => {
    fail(new Error(`The Python reference stopped (exit code ${code}):\n${log}`));
  });
  // A broken pipe is reported by `close`, with what Python wrote to stderr.
  python.stdin.on('error', () => undefined);
  createInterface({ input: python.stdout }).on('line', (line) => {
    waiting.shift()?.resolve(line);
  });

  return {
    ask(op, request) {
      return new Promise((resolve, reject) => {
        if (stopped) {
          reject(stopped);
          return;
        }
        waiting.push({
          resolve: (line) => {
            resolve(JSON.parse(line) as Answer<Requests[typeof op]['answer']>);
          },
          reject,
        });
        python.stdin.write(`${JSON.stringify({ op, ...request })}\n`);
      });
    },
    stop() {
      python.stdin.end();
    },
  };
}
