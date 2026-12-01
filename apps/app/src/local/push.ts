import { type ApiClient, type ApiError, isApiError } from '@tamal/api-client';
import { instantOf } from '@tamal/pos-documents';
import type { ConnectionStatus } from '../connectivity/connectivity';
import type { AuthProvider } from '../session/types';
import { type LocalStore, type OutboxSummary, q } from './index';
import type { PushBatch } from './outbox';

/**
 * The push loop: sends what waits in the outbox, and never loses a sale on the way
 * (contract section 5; docs/tamal/06-local-data.md section 11).
 *
 * How one push goes:
 *
 * 1. `outbox.next()` hands out a batch and writes down which documents it holds, at which
 *    revision, under which key. That is saved before a byte leaves.
 * 2. The batch is sent with its key as `Idempotency-Key` and the time of this attempt.
 * 3. The answer is settled in one transaction: a document the server has is taken off the
 *    queue only if it has not changed since it was sent; a refused one is kept and marked;
 *    the flags are kept for a manager; the batch is forgotten.
 * 4. The next batch, until nothing waits. Then the sync engine pulls, from the cursor it
 *    already holds: that brings back what was pushed, merged (a push gives no cursor).
 *
 * Anything can be cut anywhere. Before 2, nothing was sent. Between 2 and 3 (no answer, or
 * the app was killed), the same batch goes again under the same key, and the server merges
 * by id: a repeat changes nothing. After 3 there is nothing to repeat.
 *
 * **One thing at a time.** `run` never overlaps itself, and the sync engine calls it in its
 * own lane, never while it pulls. A document is therefore never in two requests at once, and
 * an older version of it can never arrive after a newer one.
 *
 * **When it cannot.** It waits and tries again by itself, each pause longer than the last
 * and never the same on two devices (`PUSH_TIMINGS`), or for as long as the server asked
 * (`Retry-After`). `wake` ends its own pause, for one try, when there is a reason to think
 * things changed: the network came back, the app came to the front, a person asked. It never
 * throws, and a failed push never stops the pull that follows.
 *
 * Like the sync engine, this is a store outside React.
 */

export type PushProblem =
  /** No answer, or an answer that is not the server's own. It tries again by itself. */
  | 'unreachable'
  /** The server asked to wait (`429`, `503`). It tries again when the server said. */
  | 'busy'
  /** The server does not know this device or this person any more. Stopped: the session layer was asked. */
  | 'unauthenticated'
  /** The app is older than the server accepts. Stopped until the app is updated. */
  | 'upgradeRequired'
  /** Anything else: a bug here or there. It tries again, with growing pauses. */
  | 'failed';

export interface PushState {
  phase: 'idle' | 'sending';
  problem: PushProblem | null;
  /** When it tries again by itself, by the device's clock (milliseconds). Null: not waiting. */
  retryAt: number | null;
  /** Pushes in a row that did not get through. */
  failures: number;
  /** When a push was last confirmed by the server. */
  lastPushedAt: number | null;
}

export type PushOutcome =
  /** Nothing was waiting. */
  | 'empty'
  /** Everything that could be sent was. */
  | 'sent'
  /** There is more than one run sends: run again. */
  | 'more'
  /** It could not, and is waiting to try again. */
  | 'waiting'
  /** It could not, and a person has to do something first. */
  | 'stopped';

export type WakeReason = 'online' | 'foreground' | 'session' | 'person';

export interface Pusher {
  getState: () => PushState;
  subscribe: (listener: () => void) => () => void;
  /** Sends what waits, batch after batch, or joins the run in progress. Never throws. */
  run: () => Promise<PushOutcome>;
  /**
   * Ends the pause the loop gave itself, for one try. A pause the server asked for
   * (`Retry-After`) is kept whatever the reason.
   */
  wake: (reason: WakeReason) => void;
}

export interface PushTimings {
  /** The first pause after a failure. Each one after it is twice as long. */
  baseMs: number;
  /** The longest pause between two tries. */
  capMs: number;
  /** How long one push may take before it counts as lost. */
  timeoutMs: number;
  /** The pause while a person has to do something (sign in again, update the app). */
  stoppedMs: number;
  /** The longest the loop waits on a `Retry-After`. */
  retryAfterCapMs: number;
  /** A wake-up this soon after the last try is ignored: a flapping network is not a reason. */
  wakeGapMs: number;
}

/**
 * Pauses of 2 s, 4 s, 8 s... up to 2 minutes, each cut at random to between half and all of
 * itself, so the tablets of a restaurant do not all come back in the same second.
 */
export const PUSH_TIMINGS: PushTimings = {
  baseMs: 2000,
  capMs: 120_000,
  timeoutMs: 20_000,
  stoppedMs: 300_000,
  retryAfterCapMs: 600_000,
  wakeGapMs: 2000,
};

/** The most documents in one push. Halved when a push is too much, doubled back as they pass. */
const MOST_DOCUMENTS_IN_A_PUSH = 100;
/** Batches in one run. More wait for the next cycle, after a pull. */
const MOST_BATCHES = 20;

/** What a person is told about what this device still has to send. */
export interface OutboxStatus {
  /**
   * - `sent`: everything sold here is on the server. The device can be closed.
   * - `waiting`: some of it is on its way. Nothing for a person to do but keep the app open.
   * - `attention`: something a person must look at: a document the server refused, a change
   *   that has waited more than a day, a session to renew, an app to update.
   */
  tone: 'sent' | 'waiting' | 'attention';
  /** Documents on their way. */
  waiting: number;
  /** Documents the server refused: kept on the device, shown to a person. */
  refused: number;
  /** When the oldest change that has not reached the server was made. */
  oldestSince: number | null;
  /** That was more than a day ago. */
  stale: boolean;
  /** A push is in the air right now. */
  sending: boolean;
  /** Why what waits is not going. Null: it is going, or nothing waits. */
  reason: 'offline' | 'unreachable' | 'busy' | 'signIn' | 'update' | 'failed' | null;
  /** When the loop tries again by itself. */
  retryAt: number | null;
}

/** A change that has waited this long is said in red: a day's sales are not on the server. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const REASON_OF = {
  unreachable: 'unreachable',
  busy: 'busy',
  unauthenticated: 'signIn',
  upgradeRequired: 'update',
  failed: 'failed',
} as const satisfies Record<PushProblem, OutboxStatus['reason']>;

export function outboxStatus(
  summary: OutboxSummary | undefined,
  push: PushState,
  connection: ConnectionStatus,
  nowMs: number,
): OutboxStatus {
  const waiting = summary?.waiting ?? 0;
  const refused = summary?.refused ?? 0;
  const oldestSince = summary?.oldestWaiting ?? summary?.oldestSince ?? null;
  const stale = oldestSince !== null && nowMs - oldestSince > STALE_AFTER_MS;
  const reason =
    waiting === 0
      ? null
      : connection === 'offline'
        ? 'offline'
        : connection === 'serverUnreachable'
          ? 'unreachable'
          : push.problem === null
            ? null
            : REASON_OF[push.problem];
  const attention = refused > 0 || stale || reason === 'signIn' || reason === 'update';
  return {
    tone: attention ? 'attention' : waiting > 0 ? 'waiting' : 'sent',
    waiting,
    refused,
    oldestSince,
    stale,
    sending: push.phase === 'sending',
    reason,
    retryAt: waiting > 0 ? push.retryAt : null,
  };
}

export interface PusherOptions {
  api: ApiClient;
  local: Pick<LocalStore, 'outbox' | 'device' | 'read'>;
  /**
   * The session layer, asked once when the server answers that it does not know the caller:
   * a session that only needed refreshing carries on, one that ended stops the loop.
   */
  auth?: Pick<AuthProvider, 'refresh'>;
  now?: () => number;
  /** Between 0 and 1, for the jitter. */
  random?: () => number;
  timings?: Partial<PushTimings>;
  /** The most documents in one push. Default: 100. */
  maxDocuments?: number;
}

/** What to do after a push that did not get through. */
type Next = 'again' | 'waiting' | 'stopped';

function describe(error: ApiError): string {
  const fields = error.details
    .map((detail) => (detail.field == null ? detail.message : `${detail.field}: ${detail.message}`))
    .slice(0, 5);
  return [`${error.code} (${error.status})`, error.message, ...fields].join(' | ').slice(0, 1000);
}

export function createPusher(options: PusherOptions): Pusher {
  const { api, local } = options;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const timings = { ...PUSH_TIMINGS, ...options.timings };
  const MOST_DOCUMENTS = Math.max(1, options.maxDocuments ?? MOST_DOCUMENTS_IN_A_PUSH);
  const listeners = new Set<() => void>();
  let state: PushState = {
    phase: 'idle',
    problem: null,
    retryAt: null,
    failures: 0,
    lastPushedAt: null,
  };
  let running: Promise<PushOutcome> | null = null;
  /** The loop's own pause. A wake-up ends it. */
  let notBefore = 0;
  /** The pause the server asked for. Nothing ends it. */
  let serverNotBefore = 0;
  let most = MOST_DOCUMENTS;
  /** Looking for the one document of a push that the server will not take. */
  let narrowing = false;
  let lastTry = Number.NEGATIVE_INFINITY;

  function set(patch: Partial<PushState>): void {
    const next = { ...state, ...patch };
    const same = (Object.keys(next) as (keyof PushState)[]).every(
      (key) => next[key] === state[key],
    );
    if (same) return;
    state = next;
    for (const listener of [...listeners]) listener();
  }

  /** Tries again later by itself: longer each time, and never at a round moment. */
  function pause(problem: PushProblem, retryAfterMs: number | null = null): 'waiting' {
    const failures = state.failures + 1;
    const longest = Math.min(timings.capMs, timings.baseMs * 2 ** Math.min(failures - 1, 30));
    notBefore = now() + Math.round(longest * (0.5 + 0.5 * random()));
    if (retryAfterMs !== null) {
      // As long as the server said, and a little more, different on each device.
      const asked = Math.min(timings.retryAfterCapMs, retryAfterMs);
      serverNotBefore = now() + asked + Math.round(Math.min(5000, 250 + asked / 10) * random());
    }
    set({ phase: 'idle', problem, failures, retryAt: Math.max(notBefore, serverNotBefore) });
    return 'waiting';
  }

  /** A person has to do something first. Looked at again every few minutes all the same. */
  function stop(problem: 'unauthenticated' | 'upgradeRequired'): 'stopped' {
    notBefore = now() + Math.round(timings.stoppedMs * (0.75 + 0.25 * random()));
    set({ phase: 'idle', problem, failures: state.failures + 1, retryAt: notBefore });
    return 'stopped';
  }

  async function askSession(): Promise<'ok' | 'ended' | 'unreachable'> {
    if (options.auth === undefined) return 'ended';
    try {
      return (await options.auth.refresh()) === null ? 'ended' : 'ok';
    } catch {
      return 'unreachable';
    }
  }

  /** Every answer that is not "here are your results", handled on purpose. */
  async function failed(
    error: unknown,
    batch: PushBatch,
    once: { askedSession: boolean; newKey: boolean },
  ): Promise<Next> {
    if (!isApiError(error)) return pause('failed');
    const size = batch.sent.length;

    // No answer at all. The push may or may not have arrived: the same batch goes again,
    // under the same key. A second timeout in a row says the batch is too much for this
    // connection: half of it next time.
    if (error.status === 0) {
      await local.outbox.attempted(batch);
      if (error.code === 'timeout' && batch.attempts >= 1 && size > 1) most = Math.ceil(size / 2);
      return pause('unreachable');
    }

    if (error.code === 'unauthenticated' || error.code === 'forbidden') {
      if (error.code === 'unauthenticated' && !once.askedSession) {
        once.askedSession = true;
        const session = await askSession();
        if (session === 'ok') return 'again';
        if (session === 'unreachable') return pause('unreachable');
      }
      return stop('unauthenticated');
    }

    if (error.code === 'upgrade_required') return stop('upgradeRequired');

    // The push does not pass the contract's models (422), or is too large for something on
    // the way (413). One document is wrong, not all of them: halve the batch until it is
    // alone, mark that one for a person, and let the rest through.
    if (error.code === 'validation_error' || error.status === 413) {
      if (size > 1) {
        narrowing = true;
        most = Math.ceil(size / 2);
        return 'again';
      }
      await local.outbox.refuse(batch, describe(error));
      narrowing = false;
      most = MOST_DOCUMENTS;
      return 'again';
    }

    // The server holds another push under this key. Cannot happen while a key names one
    // content; if it does, the documents go again under a new key and the merge sorts it out.
    if (error.code === 'idempotency_conflict' && !once.newKey) {
      once.newKey = true;
      await local.outbox.release();
      return 'again';
    }

    await local.outbox.attempted(batch);
    if (error.status === 429 || error.status === 503) return pause('busy', error.retryAfterMs);
    // A server that is failing, or something in between that answers in its place (a
    // gateway, the login page of a café's wifi).
    if (error.status >= 500 || error.code === 'bad_response') {
      return pause('unreachable', error.retryAfterMs);
    }
    return pause('failed', error.retryAfterMs);
  }

  async function drain(): Promise<PushOutcome> {
    if (now() < Math.max(notBefore, serverNotBefore)) return 'waiting';
    const once = { askedSession: false, newKey: false };
    let sent = false;
    try {
      for (let round = 0; round < MOST_BATCHES; round += 1) {
        const batch = await local.outbox.next({ maxDocuments: most });
        if (batch === null) {
          // Nothing was wrong with any one document: the push was only too large as a whole.
          if (narrowing) most = MOST_DOCUMENTS;
          narrowing = false;
          set({ phase: 'idle', problem: null, retryAt: null, failures: 0 });
          return sent ? 'sent' : 'empty';
        }
        // The documents belong to the location on the device, whoever is signed in.
        const { location } = await local.read(q.status());
        if (location === null) return 'empty';
        const device = await local.device.identity();

        set({ phase: 'sending' });
        lastTry = now();
        let results;
        try {
          const answer = await api.call('pushPosChanges', {
            body: {
              device_id: device.deviceId,
              location_id: location.id,
              // The time of this attempt, not of the first: the server measures the device's
              // clock with it.
              sent_at: instantOf(now()),
              ...batch.request,
            },
            headers: { 'Idempotency-Key': batch.key },
            timeoutMs: timings.timeoutMs,
          });
          ({ results } = answer);
        } catch (error) {
          const next = await failed(error, batch, once);
          if (next !== 'again') return next;
          continue;
        }

        const report = await local.outbox.settle(batch, results);
        sent = true;
        // Back to full pushes as they pass; not while one is being narrowed down.
        if (!narrowing) most = Math.min(MOST_DOCUMENTS, most * 2);
        // The server answered: whatever was wrong before is over, and the pauses start small
        // again if the next push fails.
        set({ lastPushedAt: now(), problem: null, retryAt: null, failures: 0 });
        // The server answered and left documents out of its answer: not confirmed, not lost.
        if (report.unanswered > 0) {
          pause('failed');
          return 'waiting';
        }
      }
      set({ phase: 'idle', problem: null, retryAt: null, failures: 0 });
      return 'more';
    } catch {
      // The device's own database, most likely. The documents are where they were.
      pause('failed');
      return 'waiting';
    }
  }

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    run() {
      running ??= drain().finally(() => {
        running = null;
        if (state.phase !== 'idle') set({ phase: 'idle' });
      });
      return running;
    },

    wake(reason) {
      if (reason !== 'person' && now() - lastTry < timings.wakeGapMs) return;
      notBefore = 0;
      if (state.retryAt === null) return;
      set({ retryAt: serverNotBefore > now() ? serverNotBefore : null });
    },
  };
}
