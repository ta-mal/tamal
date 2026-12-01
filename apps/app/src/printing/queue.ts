import {
  encodeTicket,
  type PrinterStatus,
  problemOf,
  resolveProfile,
  type Ticket,
} from '@tamal/escpos';
import type { KeyValueStore, PrinterErrorCode, PrinterTransport } from '../platform';
import { uuidv7 } from '../uuid';
import { type PrinterConfig, printerFor, type PrintingConfig, type PrintRoute } from './config';
import {
  checkPrinter,
  type DriverTimings,
  type FailureCause,
  type PrintOutcome,
  runPrintJob,
} from './driver';

/**
 * The print queue: every ticket the app prints goes through here, and none is ever lost
 * silently or printed twice by a blind retry.
 *
 * A job is in exactly one state:
 *
 *   queued      waiting for its turn (one job at a time per printer, in order)
 *   printing    the conversation with the printer is open
 *   retrying    the printer could not be reached and nothing was sent; trying again shortly
 *   printed     the printer confirmed the whole job                               (final)
 *   sent        every byte was taken by a printer that cannot confirm             (final)
 *   failed      nothing reached the paper, for sure      -> a person retries, reroutes or discards
 *   uncertain   some or all of it may be on paper        -> a person looks, then confirms or reprints
 *   cancelled   a person discarded it                                             (final)
 *
 * The two rules that make it safe:
 *
 * 1. Only a job of which NOTHING was sent is ever sent again by the app itself (`retrying`),
 *    and only a few times. After a byte of the job has left, the app stops and asks.
 * 2. The state is saved before the first byte goes. An app that dies while printing wakes up
 *    with that job `uncertain`, not `queued`.
 *
 * A reprint is a new job with the ticket marked as a copy, so a cook who already has the
 * first one does not prepare the order twice.
 */

export type PrintJobState =
  'queued' | 'printing' | 'retrying' | 'printed' | 'sent' | 'failed' | 'uncertain' | 'cancelled';

/**
 * Why a job is `failed` or `uncertain`: the driver's reason, or one of the queue's own.
 * - `no_printer`: no printer of this device is assigned to where the ticket goes.
 * - `interrupted`: the app closed while this job was printing.
 * - `stale`: the job was still waiting when the app was closed, long ago.
 */
export type JobCause = FailureCause | 'no_printer' | 'interrupted' | 'stale';

export interface PrintJob {
  id: string;
  ticket: Ticket;
  /** Where it was asked to go. */
  route: PrintRoute;
  /** The printer it is going to now: the route's, or the one a person rerouted it to. */
  printerId: string | null;
  /** That printer's name when the job was last tried, kept in case the printer is removed. */
  printerName: string | null;
  state: PrintJobState;
  cause: JobCause | null;
  /** How many times the printer was tried. */
  attempts: number;
  /** The printer said its roll is near the end. */
  paperLow: boolean;
  createdAt: string;
  updatedAt: string;
  /** Two requests with the same key are one job: a double tap does not print twice. */
  dedupeKey: string | null;
  /** The caller's own references (an order id, line ids), given back untouched. */
  source: Readonly<Record<string, string>> | null;
  /** The job this one is a reprint of. */
  copyOf: string | null;
}

export interface PrintRequest {
  ticket: Ticket;
  route: PrintRoute;
  dedupeKey?: string;
  source?: Readonly<Record<string, string>>;
}

const NEEDS_A_PERSON: readonly PrintJobState[] = ['failed', 'uncertain'];
const DONE: readonly PrintJobState[] = ['printed', 'sent'];
const SETTLED: readonly PrintJobState[] = ['printed', 'sent', 'failed', 'uncertain', 'cancelled'];

export const needsAttention = (job: PrintJob): boolean => NEEDS_A_PERSON.includes(job.state);
export const isDone = (job: PrintJob): boolean => DONE.includes(job.state);
export const isSettled = (job: PrintJob): boolean => SETTLED.includes(job.state);

/** The reasons worth one more try by the app itself: the network's, never the printer's own. */
const TRANSIENT: readonly JobCause[] = ['timeout', 'unreachable', 'refused', 'closed', 'failed'];

export interface QueueOptions {
  transport: PrinterTransport;
  /** The printers of this device, read each time a job runs. */
  getConfig: () => PrintingConfig;
  store: PrintQueueStore;
  timings?: Partial<DriverTimings>;
  /** How many times a printer that cannot be reached is tried before a person is asked. */
  maxAttempts?: number;
  /** The wait before each new try. */
  retryDelayMs?: number;
  /**
   * After a printer could not be reached, the jobs behind it fail at once for this long
   * instead of each waiting for its own timeout: five tickets for a dead printer are known
   * to have failed in seconds, not in a minute.
   */
  breakerMs?: number;
  /** A waiting job older than this when the app starts is not printed by itself any more. */
  staleMs?: number;
  /**
   * A job that needed a person for longer than this is closed when the app starts: nobody
   * reprints yesterday's kitchen ticket, and the list must not grow for ever.
   */
  forgetMs?: number;
  /**
   * How long a printer that did not answer is not asked again: the status question for one
   * that never answered it, the end-of-job confirmation for one that reports its state but
   * never confirmed. Without it every ticket would wait out a timeout before being `sent`.
   */
  silentMs?: number;
  /** Finished jobs kept for the list. Jobs that need a person are always kept. */
  keepFinished?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  newId?: () => string;
}

/** Where the jobs are kept between runs of the app. */
export interface PrintQueueStore {
  load: () => PrintJob[];
  save: (jobs: readonly PrintJob[]) => void;
}

/** What the queue learns about a printer each time it talks to it. */
export interface PrinterHealth {
  /** unknown: not looked at yet. ready: reachable. problem: it says why. unreachable: no answer. */
  state: 'unknown' | 'checking' | 'ready' | 'problem' | 'unreachable';
  /** Set for `problem` and `unreachable`. */
  cause: FailureCause | null;
  /** False when the printer takes jobs and never says how it is. Null until known. */
  reports: boolean | null;
  paperLow: boolean;
  checkedAt: string | null;
}

export const UNKNOWN_HEALTH: PrinterHealth = {
  state: 'unknown',
  cause: null,
  reports: null,
  paperLow: false,
  checkedAt: null,
};

export interface PrintQueue {
  /** Every job, oldest first. The same array until something changes. */
  getState: () => readonly PrintJob[];
  subscribe: (listener: () => void) => () => void;
  /** Reads the saved jobs and carries on. Call once, when the app starts. */
  start: () => void;
  /** Asks for a ticket to be printed. Never throws: a problem is a state of the job. */
  enqueue: (request: PrintRequest) => PrintJob;
  /**
   * Sends a `failed` job again, to its printer or to another one. Nothing of it was printed,
   * so it goes out as it is, with no copy mark.
   */
  retry: (jobId: string, printerId?: string) => void;
  /**
   * Prints a copy of a job, to its printer or to another one, marked as a reprint. An
   * `uncertain` job is closed by it: the copy takes its place.
   */
  reprint: (jobId: string, printerId?: string) => PrintJob | null;
  /**
   * A person says this ticket is on paper: they looked and the `uncertain` job did print, or
   * they printed a `failed` one another way (the system's print dialog).
   */
  confirm: (jobId: string) => void;
  /** A person does not want this job any more. */
  cancel: (jobId: string) => void;
  /** Resolves when the job is printed or sent, or when it needs a person. */
  whenSettled: (jobId: string) => Promise<PrintJob>;
  /** Called every time a job is settled, including one a person retried an hour later. */
  onSettled: (listener: (job: PrintJob) => void) => () => void;
  /** Looks at a printer without printing, in turn with its jobs. */
  check: (printerId: string) => Promise<PrinterHealth>;
  getHealth: () => Readonly<Record<string, PrinterHealth>>;
}

const KEY = 'printQueue';

/** The queue's storage over `platform.prefs`. A list that cannot be read is an empty one. */
export function createPrefsQueueStore(prefs: KeyValueStore): PrintQueueStore {
  return {
    load() {
      try {
        const stored: unknown = JSON.parse(prefs.get(KEY) ?? '[]');
        return Array.isArray(stored) ? (stored as PrintJob[]).filter(looksLikeAJob) : [];
      } catch {
        return [];
      }
    },
    save(jobs) {
      prefs.set(KEY, JSON.stringify(jobs));
    },
  };
}

function looksLikeAJob(value: unknown): value is PrintJob {
  if (typeof value !== 'object' || value === null) return false;
  const job = value as Record<string, unknown>;
  const ticket = job.ticket as Record<string, unknown> | null | undefined;
  return (
    typeof job.id === 'string' &&
    typeof job.state === 'string' &&
    typeof job.createdAt === 'string' &&
    typeof ticket === 'object' &&
    ticket !== null &&
    Array.isArray(ticket.blocks) &&
    typeof job.route === 'object' &&
    job.route !== null
  );
}

function healthOf(outcome: PrintOutcome, at: string): PrinterHealth {
  if (outcome.result === 'not_started' && outcome.status === null) {
    return { ...UNKNOWN_HEALTH, state: 'unreachable', cause: outcome.cause, checkedAt: at };
  }
  const cause = outcome.result === 'printed' || outcome.result === 'sent' ? null : outcome.cause;
  return fromStatus(outcome.status, cause, at);
}

function fromStatus(
  status: PrinterStatus | null,
  cause: FailureCause | null,
  at: string,
): PrinterHealth {
  return {
    state: cause === null ? 'ready' : 'problem',
    cause,
    reports: status !== null,
    paperLow: status?.paperLow === true,
    checkedAt: at,
  };
}

export function createPrintQueue(options: QueueOptions): PrintQueue {
  const {
    transport,
    getConfig,
    store,
    maxAttempts = 2,
    retryDelayMs = 1500,
    breakerMs = 10_000,
    staleMs = 10 * 60_000,
    forgetMs = 24 * 60 * 60_000,
    silentMs = 2 * 60_000,
    keepFinished = 30,
    now = Date.now,
    wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    newId = uuidv7,
  } = options;

  let jobs: readonly PrintJob[] = [];
  let health: Readonly<Record<string, PrinterHealth>> = {};
  const listeners = new Set<() => void>();
  const settledListeners = new Set<(job: PrintJob) => void>();
  /** One conversation at a time per printer: the tail of each printer's chain of work. */
  const chains = new Map<string, Promise<unknown>>();
  /** Printers that just could not be reached, and until when their jobs fail at once. */
  const broken = new Map<string, { until: number; cause: JobCause }>();
  /** Printers that did not answer a status question, and until when they are not asked. */
  const silent = new Map<string, number>();
  /** Printers that reported their state and did not confirm a job, and until when. */
  const unconfirming = new Map<string, number>();
  let nonce = 0;

  const iso = () => new Date(now()).toISOString();

  function emit(): void {
    for (const listener of listeners) listener();
  }

  /** Finished jobs beyond the newest few are dropped. A job that needs a person never is. */
  function trim(all: readonly PrintJob[]): readonly PrintJob[] {
    const finished = all.filter((job) => isDone(job) || job.state === 'cancelled');
    const drop = new Set(
      finished.slice(0, Math.max(0, finished.length - keepFinished)).map((job) => job.id),
    );
    return drop.size === 0 ? all : all.filter((job) => !drop.has(job.id));
  }

  function setJobs(next: readonly PrintJob[]): void {
    jobs = trim(next);
    store.save(jobs);
    emit();
  }

  function setHealth(printerId: string, next: PrinterHealth): void {
    health = { ...health, [printerId]: next };
    emit();
  }

  const find = (jobId: string): PrintJob | undefined => jobs.find((job) => job.id === jobId);

  function update(jobId: string, change: Partial<PrintJob>): PrintJob | undefined {
    const current = find(jobId);
    if (current === undefined) return undefined;
    const next: PrintJob = { ...current, ...change, updatedAt: iso() };
    setJobs(jobs.map((job) => (job.id === jobId ? next : job)));
    // Also when a person moves a job from one settled state to another: an `uncertain` job
    // they confirm is `printed` from then on, and whoever waits for that must hear it.
    if (isSettled(next) && next.state !== current.state) {
      for (const listener of settledListeners) listener(next);
    }
    return next;
  }

  /** Runs `task` when everything asked of this printer before it has finished. */
  function inTurn<T>(printerId: string, task: () => Promise<T>): Promise<T> {
    const previous = chains.get(printerId) ?? Promise.resolve();
    const next = previous.then(task, task);
    chains.set(
      printerId,
      next.catch(() => undefined),
    );
    return next;
  }

  async function attempt(printer: PrinterConfig, ticket: Ticket): Promise<PrintOutcome> {
    const profile = resolveProfile(printer.settings);
    const askStatus = (silent.get(printer.id) ?? 0) <= now();
    const expectConfirmation = (unconfirming.get(printer.id) ?? 0) <= now();
    nonce += 1;
    const outcome = await runPrintJob(
      transport,
      printer.target,
      profile.dialect,
      encodeTicket(ticket, profile),
      {
        ...(options.timings === undefined ? {} : { timings: options.timings }),
        askStatus,
        expectConfirmation,
        nonce,
        now,
      },
    );
    // A printer that took the job and said nothing is not asked again for a while; one that
    // said how it is and then did not confirm is not waited for again for as long.
    if (askStatus && outcome.result === 'sent' && outcome.status === null) {
      silent.set(printer.id, now() + silentMs);
    }
    if (expectConfirmation && outcome.result === 'sent' && outcome.status !== null) {
      unconfirming.set(printer.id, now() + silentMs);
    }
    if (outcome.result === 'printed') unconfirming.delete(printer.id);
    if (askStatus || outcome.result !== 'sent') setHealth(printer.id, healthOf(outcome, iso()));
    return outcome;
  }

  async function run(jobId: string): Promise<void> {
    for (;;) {
      const job = find(jobId);
      // Cancelled, rerouted or already handled while it waited its turn.
      if (job?.state !== 'queued' || job.printerId === null) return;
      const printer = getConfig().printers.find((each) => each.id === job.printerId);
      if (printer === undefined) {
        update(jobId, { state: 'failed', cause: 'no_printer' });
        return;
      }
      const breaker = broken.get(printer.id);
      if (breaker !== undefined && breaker.until > now()) {
        update(jobId, { state: 'failed', cause: breaker.cause, printerName: printer.name });
        return;
      }

      // Saved as `printing` before the first byte goes: if the app dies now, it wakes up
      // knowing this job may be on paper.
      update(jobId, { state: 'printing', attempts: job.attempts + 1, printerName: printer.name });
      const outcome = await attempt(printer, job.ticket);

      if (outcome.result === 'printed' || outcome.result === 'sent') {
        broken.delete(printer.id);
        update(jobId, {
          state: outcome.result,
          cause: null,
          paperLow: outcome.status?.paperLow === true,
        });
        return;
      }
      if (outcome.result === 'uncertain') {
        update(jobId, { state: 'uncertain', cause: outcome.cause });
        return;
      }
      // Nothing was sent. Worth another try only when the network, not the printer, said no.
      const tries = find(jobId)?.attempts ?? maxAttempts;
      if (TRANSIENT.includes(outcome.cause) && outcome.status === null && tries < maxAttempts) {
        update(jobId, { state: 'retrying', cause: outcome.cause });
        await wait(retryDelayMs);
        // Still wanted? A person may have cancelled or rerouted it meanwhile.
        if (find(jobId)?.state !== 'retrying') return;
        update(jobId, { state: 'queued' });
        continue;
      }
      if (TRANSIENT.includes(outcome.cause) && outcome.status === null) {
        broken.set(printer.id, { until: now() + breakerMs, cause: outcome.cause });
      }
      update(jobId, { state: 'failed', cause: outcome.cause });
      return;
    }
  }

  /** Puts a queued job in its printer's line, or fails it now when it has nowhere to go. */
  function dispatch(job: PrintJob): void {
    if (!transport.isAvailable) {
      update(job.id, { state: 'failed', cause: 'unavailable' satisfies PrinterErrorCode });
      return;
    }
    if (job.printerId === null) {
      update(job.id, { state: 'failed', cause: 'no_printer' });
      return;
    }
    void inTurn(job.printerId, () => run(job.id));
  }

  function add(request: PrintRequest, extra: Partial<PrintJob> = {}): PrintJob {
    const at = iso();
    const printer = printerFor(getConfig(), request.route);
    const job: PrintJob = {
      id: newId(),
      ticket: request.ticket,
      route: request.route,
      printerId: printer?.id ?? null,
      printerName: printer?.name ?? null,
      state: 'queued',
      cause: null,
      attempts: 0,
      paperLow: false,
      createdAt: at,
      updatedAt: at,
      dedupeKey: request.dedupeKey ?? null,
      source: request.source ?? null,
      copyOf: null,
      ...extra,
    };
    setJobs([...jobs, job]);
    dispatch(job);
    return find(job.id) ?? job;
  }

  function onSettled(listener: (job: PrintJob) => void): () => void {
    settledListeners.add(listener);
    return () => {
      settledListeners.delete(listener);
    };
  }

  return {
    getState: () => jobs,
    getHealth: () => health,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    start() {
      const at = iso();
      const restored = store.load().map((job): PrintJob => {
        // It was on its way when the app closed: nobody knows how far it got.
        if (job.state === 'printing') {
          return { ...job, state: 'uncertain', cause: 'interrupted', updatedAt: at };
        }
        if (needsAttention(job) && now() - Date.parse(job.updatedAt) > forgetMs) {
          return { ...job, state: 'cancelled', updatedAt: at };
        }
        if (job.state === 'queued' || job.state === 'retrying') {
          const age = now() - Date.parse(job.createdAt);
          // A ticket from hours ago must not come out by itself in the middle of a service.
          return age > staleMs
            ? { ...job, state: 'failed', cause: 'stale', updatedAt: at }
            : { ...job, state: 'queued', updatedAt: at };
        }
        return job;
      });
      setJobs([...restored, ...jobs]);
      for (const job of restored) if (job.state === 'queued') dispatch(job);
    },

    enqueue(request) {
      if (request.dedupeKey !== undefined) {
        const same = jobs.find(
          (job) => job.dedupeKey === request.dedupeKey && job.state !== 'cancelled',
        );
        if (same !== undefined) return same;
      }
      return add(request);
    },

    retry(jobId, printerId) {
      const job = find(jobId);
      if (job?.state !== 'failed') return;
      const target = printerId ?? job.printerId ?? printerFor(getConfig(), job.route)?.id ?? null;
      const printer = getConfig().printers.find((each) => each.id === target);
      // A person asked: try for real, whatever happened a moment ago.
      if (target !== null) broken.delete(target);
      const next = update(jobId, {
        state: 'queued',
        cause: null,
        attempts: 0,
        printerId: printer?.id ?? null,
        printerName: printer?.name ?? job.printerName,
      });
      if (next !== undefined) dispatch(next);
    },

    reprint(jobId, printerId) {
      const job = find(jobId);
      if (job === undefined || !isSettled(job) || job.ticket.blocks.length === 0) return null;
      const target = printerId ?? job.printerId;
      if (target !== null) broken.delete(target);
      if (job.state === 'uncertain') update(jobId, { state: 'cancelled' });
      return add(
        {
          // A job of which nothing was printed is not a copy of anything.
          ticket: { ...job.ticket, copy: job.state !== 'failed' && job.state !== 'cancelled' },
          route: target === null ? job.route : { to: 'printer', printerId: target },
          ...(job.source === null ? {} : { source: job.source }),
        },
        { copyOf: job.id },
      );
    },

    confirm(jobId) {
      const job = find(jobId);
      if (job === undefined || !needsAttention(job)) return;
      update(jobId, { state: 'printed', cause: null });
    },

    cancel(jobId) {
      const job = find(jobId);
      // A job that is printing cannot be taken back, and a finished one has nothing to cancel.
      if (job === undefined || job.state === 'printing' || isDone(job)) return;
      update(jobId, { state: 'cancelled' });
    },

    whenSettled(jobId) {
      const job = find(jobId);
      if (job === undefined) return Promise.reject(new Error(`No print job ${jobId}.`));
      if (isSettled(job)) return Promise.resolve(job);
      return new Promise((resolve) => {
        const stop = onSettled((settled) => {
          if (settled.id !== jobId) return;
          stop();
          resolve(settled);
        });
      });
    },

    onSettled,

    check(printerId) {
      const printer = getConfig().printers.find((each) => each.id === printerId);
      if (printer === undefined) return Promise.resolve(UNKNOWN_HEALTH);
      if (!transport.isAvailable) {
        const next: PrinterHealth = {
          ...UNKNOWN_HEALTH,
          state: 'unreachable',
          cause: 'unavailable',
        };
        setHealth(printerId, next);
        return Promise.resolve(next);
      }
      setHealth(printerId, { ...(health[printerId] ?? UNKNOWN_HEALTH), state: 'checking' });
      return inTurn(printerId, async () => {
        const profile = resolveProfile(printer.settings);
        const result = await checkPrinter(transport, printer.target, profile.dialect, {
          ...(options.timings === undefined ? {} : { timings: options.timings }),
          now,
        });
        let next: PrinterHealth;
        if (result.reachable) {
          // It is there: jobs may try it again, and whether it reports is now known.
          broken.delete(printerId);
          if (result.status === null) silent.set(printerId, now() + silentMs);
          else silent.delete(printerId);
          const problem = result.status === null ? null : problemOf(result.status);
          next = fromStatus(result.status, problem, iso());
        } else {
          next = { ...UNKNOWN_HEALTH, state: 'unreachable', cause: result.cause, checkedAt: iso() };
        }
        setHealth(printerId, next);
        return next;
      });
    },
  };
}
