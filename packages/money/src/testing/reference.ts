/**
 * Asks the server's implementation of the money rules, in Python, from a test.
 *
 * It starts `packages/money/reference/server.py` once, with uv, and talks to it over its
 * stdin and stdout: one JSON request per line, one JSON answer per line, in the same order.
 * Without uv the tests that need it are skipped on a developer's machine. In CI that is an
 * error, so CI can never skip them quietly.
 */
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Order, SyncFlag } from '@tamal/api-client';

const REPO_DIR = fileURLToPath(new URL('../../../..', import.meta.url));
const SCRIPT = 'packages/money/reference/server.py';

export const canAskPython = spawnSync('uv', ['--version']).status === 0;
if (!canAskPython && process.env.CI) {
  throw new Error('uv is not installed: the money rules cannot be compared with the server.');
}

/** The server refused the input: a validation error, or an amount it cannot compute. */
export interface Refused {
  ok: false;
  error: string;
}
export type Answer<T> = ({ ok: true } & T) | Refused;

export interface Requests {
  order: { request: { order: Order }; answer: { order: Order } };
  push: {
    request: { order: Order };
    answer: { outcome: string; flags: SyncFlag[]; order: Order | null };
  };
  split_evenly: { request: { total: string; parts: string }; answer: { result: string[] } };
  allocate: { request: { total: string; weights: string[] }; answer: { result: string[] } };
  tax_included: { request: { net: string; rate: string }; answer: { result: string } };
  discount_amount: {
    // #1744: `qty` is the line's quantity, for a courtesy on some of its units
    request: { base: string; discount: unknown; qty?: string };
    answer: { result: string };
  };
  round_half_up: { request: { value: string }; answer: { result: string } };
  expected_cash: {
    request: {
      opening_float: string;
      cash_payments: string;
      cash_in: string;
      cash_out: string;
      withdrawals: string;
      corrections: string;
    };
    answer: { result: string };
  };
  tip_suggestions: { request: { total: string; percents: string[] }; answer: { result: string[] } };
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
