import { newIdempotencyKey } from '@tamal/api-client';
import type { KeyValue } from './config';
import type { PrintDriver, PrintFailure, PrintJob } from './queue';

/**
 * Tickets nobody waits on: the shift report, a reprint, whatever a person asks for and walks
 * away from. A job here is saved on the device, held while its printer does not answer, tried
 * again by itself a few times, and always in one state a person can see and act on.
 *
 * (The kitchen ticket, the bill and the receipt do NOT go through here: their callers wait for
 * the outcome and mark lines sent or record events only when paper came out, so a ticket held
 * for later would be printed twice by a second "enviar".)
 *
 * | state       | means                                                                    |
 * |-------------|--------------------------------------------------------------------------|
 * | `waiting`   | not printed yet: its turn, or a retry already scheduled                  |
 * | `printing`  | the driver has it                                                        |
 * | `printed`   | the printer took it                                                      |
 * | `failed`    | nothing reached the paper, for sure: a person retries or discards        |
 * | `uncertain` | some of it may be on paper (a timeout, or the app closed while printing): |
 * |             | a person looks, then confirms it or reprints it as a copy                |
 *
 * Only a job of which nothing was sent is sent again by the queue itself.
 */

export type JobState = 'waiting' | 'printing' | 'printed' | 'failed' | 'uncertain';

/** Why a job is not printed: the driver's reason, or the queue's own. */
export type HeldReason = PrintFailure | 'stale' | 'restarted';

export interface HeldJob {
  id: string;
  job: PrintJob;
  /** True for a reprint: the ticket carries the "REIMPRESIÓN" mark and never opens the drawer. */
  copy: boolean;
  state: JobState;
  reason?: HeldReason;
  /** Attempts so far, retries included. */
  tries: number;
  createdAt: number;
}

/** The wait before each automatic retry. Past the last one the job is `failed`. */
export const RETRY_DELAYS_MS: readonly number[] = [2_000, 10_000, 30_000, 60_000];

/** A held job older than this when the app starts is not printed by itself: it is a service ago. */
export const STALE_MS = 10 * 60_000;

const KEEP = 50;
const KEY = 'tamal.print.queue';
const VERSION = 1;

export interface PrintQueue {
  jobs: () => readonly HeldJob[];
  subscribe: (listener: () => void) => () => void;
  /** Takes the job and returns at once. A job id the queue already has changes nothing. `copy`:
   * the job is held as a copy (a reprint whose original this queue never held, #2000). */
  submit: (job: PrintJob, options?: { copy?: boolean }) => void;
  /** Sends a `waiting` or `failed` job again now. */
  retry: (id: string) => void;
  /** Sends every `waiting` and `failed` job again now: the printer is back. */
  retryAll: () => void;
  /** A person looked at an `uncertain` job and the paper is there. */
  confirmPrinted: (id: string) => void;
  /** A new job with the same ticket, marked as a copy. Returns its id, or null if `id` is unknown. */
  reprintAsCopy: (id: string) => string | null;
  discard: (id: string) => void;
  /** Forgets every job and stops every retry: the tablet left its location. */
  clear: () => void;
}

export interface QueueDeps {
  /** The driver in use now (the shell may plug it in after the queue exists). */
  driver: () => PrintDriver;
  store: KeyValue;
  clock?: () => number;
}

const RETRYABLE: readonly PrintFailure[] = ['offline', 'paper_out', 'cover_open'];

function readSaved(raw: string | null): HeldJob[] {
  if (raw === null) return [];
  try {
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== 'object' || saved === null) return [];
    const { version, jobs } = saved as { version?: unknown; jobs?: unknown };
    if (version !== VERSION || !Array.isArray(jobs)) return [];
    return (jobs as unknown[]).filter((each): each is HeldJob => {
      if (typeof each !== 'object' || each === null) return false;
      const held = each as Partial<Record<keyof HeldJob, unknown>>;
      const job = held.job;
      return (
        typeof held.id === 'string' &&
        typeof held.createdAt === 'number' &&
        typeof held.tries === 'number' &&
        typeof job === 'object' &&
        job !== null &&
        typeof (job as { ticket?: unknown }).ticket === 'object' &&
        typeof held.state === 'string' &&
        ['waiting', 'printing', 'printed', 'failed', 'uncertain'].includes(held.state)
      );
    });
  } catch {
    return [];
  }
}

export function createPrintQueue(deps: QueueDeps): PrintQueue {
  const clock = deps.clock ?? Date.now;
  const listeners = new Set<() => void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const ready: string[] = [];
  let running = false;

  let list: HeldJob[] = readSaved(deps.store.get(KEY)).map((held) => {
    // The app closed while the driver had it: the paper may be out already.
    if (held.state === 'printing') return { ...held, state: 'uncertain', reason: 'restarted' };
    if (held.state === 'waiting' && clock() - held.createdAt > STALE_MS) {
      return { ...held, state: 'failed', reason: 'stale' };
    }
    return held;
  });

  function commit(next: HeldJob[]): void {
    list = next;
    deps.store.set(KEY, JSON.stringify({ version: VERSION, jobs: list }));
    for (const listener of listeners) listener();
  }

  function change(id: string, patch: Partial<HeldJob>): void {
    commit(list.map((held) => (held.id === id ? { ...held, ...patch } : held)));
  }

  /** Old finished jobs go first; one that still needs a person or the printer never does. */
  function prune(): void {
    const excess = list.length - KEEP;
    if (excess <= 0) return;
    // Printed ones first: a failed job is one a person may still want to retry.
    const droppable = [
      ...list.filter((held) => held.state === 'printed'),
      ...list.filter((held) => held.state === 'failed'),
    ];
    const drop = new Set(droppable.slice(0, excess).map((held) => held.id));
    commit(list.filter((held) => !drop.has(held.id)));
  }

  function schedule(id: string, delayMs: number): void {
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        enqueue(id);
      }, delayMs),
    );
  }

  function enqueue(id: string): void {
    if (!ready.includes(id)) ready.push(id);
    void pump();
  }

  async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
      for (let id = ready.shift(); id !== undefined; id = ready.shift()) {
        const held = list.find((each) => each.id === id);
        if (held?.state !== 'waiting') continue;
        const tries = held.tries + 1;
        change(id, { state: 'printing', tries });
        let outcome;
        try {
          outcome = await deps.driver().print(held.job);
        } catch {
          outcome = { ok: false, reason: 'offline' } as const;
        }
        // A person may have discarded it while the printer worked.
        if (!list.some((each) => each.id === id)) continue;
        if (outcome.ok) {
          change(id, { state: 'printed' });
        } else if (outcome.reason === 'timeout') {
          change(id, { state: 'uncertain', reason: 'timeout' });
        } else if (RETRYABLE.includes(outcome.reason) && tries <= RETRY_DELAYS_MS.length) {
          change(id, { state: 'waiting', reason: outcome.reason });
          schedule(id, RETRY_DELAYS_MS[tries - 1] ?? 0);
        } else {
          change(id, { state: 'failed', reason: outcome.reason });
        }
        prune();
      }
    } finally {
      running = false;
    }
  }

  // A held job that is not too old comes out by itself, after the first wait.
  for (const held of list) {
    if (held.state === 'waiting') schedule(held.id, RETRY_DELAYS_MS[0] ?? 0);
  }

  function restart(id: string): void {
    clearTimeout(timers.get(id));
    timers.delete(id);
    change(id, { state: 'waiting', tries: 0 });
    enqueue(id);
  }

  return {
    jobs: () => list,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    submit(job, options) {
      if (list.some((held) => held.id === job.id)) return;
      const copy = options?.copy === true;
      commit([...list, { id: job.id, job, copy, state: 'waiting', tries: 0, createdAt: clock() }]);
      enqueue(job.id);
    },
    retry(id) {
      const held = list.find((each) => each.id === id);
      if (held?.state === 'waiting' || held?.state === 'failed') restart(id);
    },
    retryAll() {
      for (const held of list) {
        if (held.state === 'waiting' || held.state === 'failed') restart(held.id);
      }
    },
    confirmPrinted(id) {
      if (list.some((held) => held.id === id && held.state === 'uncertain')) {
        change(id, { state: 'printed' });
      }
    },
    reprintAsCopy(id) {
      const held = list.find((each) => each.id === id);
      if (held === undefined) return null;
      const base = held.id.split(':copy:')[0] ?? held.id;
      // Never a number that was used: the driver remembers the id of what it printed, so a
      // reused id would answer "printed" with no paper.
      const copyId = `${base}:copy:${newIdempotencyKey().slice(0, 8)}`;
      // A copy is for reading: it never opens the cash drawer.
      const rest = { ...held.job.ticket, openDrawer: false };
      commit([
        ...list,
        {
          id: copyId,
          job: { ...held.job, id: copyId, ticket: { ...rest, copy: true } },
          copy: true,
          state: 'waiting',
          tries: 0,
          createdAt: clock(),
        },
      ]);
      enqueue(copyId);
      return copyId;
    },
    clear() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      ready.length = 0;
      commit([]);
    },
    discard(id) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      commit(list.filter((held) => held.id !== id));
    },
  };
}
