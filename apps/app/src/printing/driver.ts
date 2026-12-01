import {
  countLines,
  type Dialect,
  mergeStatus,
  type PrinterStatus,
  problemOf,
  type StatusProblem,
  statusProtocol,
  UNKNOWN_STATUS,
} from '@tamal/escpos';
import {
  type PrinterConnection,
  type PrinterErrorCode,
  type PrinterTarget,
  type PrinterTransport,
  toPrinterError,
} from '../platform';

/**
 * One print job, as a conversation with the printer.
 *
 * Sending bytes proves nothing: a network printer takes a job with its cover open. So a job
 * is four steps on one connection, and what the printer says (or does not say) at each one
 * decides what the app may claim afterwards:
 *
 *   1. ask the printer how it is     a problem here stops the job before a byte of it is sent
 *   2. send the job and a mark       the mark is a command the printer answers only after it
 *                                    has worked through everything before it
 *   3. wait for the mark's answer    it came: the ticket is PRINTED
 *   4. no answer: ask again why      the printer is fine: SENT (it just does not confirm)
 *                                    it has a problem, or went silent: UNCERTAIN
 *
 * The outcome never says more than is known. In particular it separates "nothing reached the
 * paper" (`not_started`: safe to send again) from "some or all of it may be on paper"
 * (`uncertain`: only a person can decide), which is what keeps a retry from printing twice.
 */

/** Why a job did not end as printed: the transport's reason, or the printer's own. */
export type FailureCause = PrinterErrorCode | StatusProblem | 'no_confirmation';

export type PrintOutcome =
  /** The printer confirmed it worked through the whole job. */
  | { result: 'printed'; status: PrinterStatus }
  /** Every byte was taken, and this printer does not confirm. As good as it can be known. */
  | { result: 'sent'; status: PrinterStatus | null }
  /** Nothing of the job was sent, or the connection never opened. Sending again is safe. */
  | { result: 'not_started'; cause: FailureCause; status: PrinterStatus | null }
  /** The job went out, in part or whole, and the printer did not confirm it. */
  | { result: 'uncertain'; cause: FailureCause; status: PrinterStatus | null };

export interface DriverTimings {
  /** Opening the connection. A printer on the same network answers in milliseconds. */
  connectMs: number;
  /** Waiting for the answer to one status question. */
  statusMs: number;
  /** Handing the job to the system. */
  writeMs: number;
  /** Waiting for the confirmation: this much, plus `confirmPerLineMs` for each printed line. */
  confirmBaseMs: number;
  confirmPerLineMs: number;
  /** One read never waits longer than this, so a deadline is kept to a fraction of a second. */
  readSliceMs: number;
  /**
   * How long the connection is kept open after a job nobody will confirm, before closing it:
   * time for the last bytes to leave this device, so closing cannot cut the ticket short.
   */
  lingerMs: number;
}

export const DEFAULT_TIMINGS: DriverTimings = {
  connectMs: 3000,
  statusMs: 700,
  writeMs: 8000,
  // The slowest printers move paper at about 70 mm a second: 8 lines a second or more.
  confirmBaseMs: 4000,
  confirmPerLineMs: 150,
  readSliceMs: 400,
  lingerMs: 250,
};

export interface JobOptions {
  timings?: Partial<DriverTimings>;
  /**
   * False skips step 1 and the mark: for a printer known not to answer, so it does not cost
   * a wait on every ticket. The outcome is then `sent` at best.
   */
  askStatus?: boolean;
  /**
   * False sends the job without the mark and does not wait for a confirmation: for a
   * printer known to report its state but not the end of a job. Its state is still asked
   * first, so a problem still stops the job; the outcome is `sent` at best.
   */
  expectConfirmation?: boolean;
  /** A number of the caller's, different for each job: it goes into the mark. */
  nonce?: number;
  now?: () => number;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

const causeOf = (error: unknown): PrinterErrorCode => toPrinterError(error).code;

/**
 * Asks every status question of the dialect, one at a time. Null when the printer did not
 * answer the first one: it is a printer that does not report, and the rest are not asked.
 * Throws when the connection itself fails.
 */
async function askStatus(
  connection: PrinterConnection,
  dialect: Dialect,
  timings: DriverTimings,
  now: () => number,
): Promise<PrinterStatus | null> {
  let status: PrinterStatus | null = null;
  for (const query of statusProtocol(dialect).queries) {
    await connection.write(query.bytes, timings.writeMs);
    const deadline = now() + timings.statusMs;
    let received: Uint8Array = new Uint8Array();
    let part = query.parse(received);
    while (part === null && now() < deadline) {
      const wait = Math.max(1, Math.min(timings.readSliceMs, deadline - now()));
      received = concat(received, await connection.read(64, wait));
      part = query.parse(received);
    }
    if (part === null) {
      if (status === null) return null;
      continue;
    }
    status = mergeStatus(status ?? UNKNOWN_STATUS, part);
  }
  return status;
}

/** Runs one job. Never throws: whatever happens is an outcome. */
export async function runPrintJob(
  transport: PrinterTransport,
  target: PrinterTarget,
  dialect: Dialect,
  job: Uint8Array,
  options: JobOptions = {},
): Promise<PrintOutcome> {
  const timings = { ...DEFAULT_TIMINGS, ...options.timings };
  const now = options.now ?? Date.now;

  let connection: PrinterConnection;
  try {
    connection = await transport.connect(target, timings.connectMs);
  } catch (error) {
    return { result: 'not_started', cause: causeOf(error), status: null };
  }

  try {
    // 1. How is the printer? A problem it reports means the job is not sent at all.
    let before: PrinterStatus | null = null;
    if (options.askStatus !== false) {
      try {
        before = await askStatus(connection, dialect, timings, now);
      } catch (error) {
        return { result: 'not_started', cause: causeOf(error), status: null };
      }
      const problem = before === null ? null : problemOf(before);
      if (problem !== null) return { result: 'not_started', cause: problem, status: before };
    }

    // 2. The job. The mark goes with it only to a printer that answers: a silent one may
    // not know the command, and what it does with an unknown command is its own business.
    const mark = statusProtocol(dialect).completion(options.nonce ?? now());
    const confirms = before !== null && options.expectConfirmation !== false;
    try {
      await connection.write(confirms ? concat(job, mark.bytes) : job, timings.writeMs);
    } catch (error) {
      return { result: 'uncertain', cause: causeOf(error), status: before };
    }
    if (!confirms || before === null) {
      // Nobody will answer. Listen a moment anyway, so the job is on its way before the
      // connection closes.
      await connection.read(16, timings.lingerMs).catch(() => undefined);
      return { result: 'sent', status: before };
    }

    // 3. The printer answers the mark when it has printed everything before it.
    const deadline = now() + timings.confirmBaseMs + countLines(job) * timings.confirmPerLineMs;
    let received: Uint8Array = new Uint8Array();
    try {
      while (now() < deadline) {
        const wait = Math.max(1, Math.min(timings.readSliceMs, deadline - now()));
        received = concat(received, await connection.read(64, wait));
        if (mark.confirms(received)) return { result: 'printed', status: before };
      }
    } catch (error) {
      return { result: 'uncertain', cause: causeOf(error), status: before };
    }

    // 4. No confirmation. Its state now says whether to worry.
    let after: PrinterStatus | null;
    try {
      after = await askStatus(connection, dialect, timings, now);
    } catch (error) {
      return { result: 'uncertain', cause: causeOf(error), status: before };
    }
    if (after === null) return { result: 'uncertain', cause: 'no_confirmation', status: before };
    const problem = problemOf(after);
    if (problem !== null) return { result: 'uncertain', cause: problem, status: after };
    // It is ready, it took the job, and it does not answer the mark: a printer that reports
    // its state but not the end of a job.
    return { result: 'sent', status: after };
  } finally {
    await connection.close();
  }
}

/** What a look at the printer found, without printing anything. */
export type StatusCheck =
  /** It answered. `status` is what it said; null when it took the connection and said nothing. */
  { reachable: true; status: PrinterStatus | null } | { reachable: false; cause: PrinterErrorCode };

export async function checkPrinter(
  transport: PrinterTransport,
  target: PrinterTarget,
  dialect: Dialect,
  options: Pick<JobOptions, 'timings' | 'now'> = {},
): Promise<StatusCheck> {
  const timings = { ...DEFAULT_TIMINGS, ...options.timings };
  let connection: PrinterConnection;
  try {
    connection = await transport.connect(target, timings.connectMs);
  } catch (error) {
    return { reachable: false, cause: causeOf(error) };
  }
  try {
    return {
      reachable: true,
      status: await askStatus(connection, dialect, timings, options.now ?? Date.now),
    };
  } catch (error) {
    return { reachable: false, cause: causeOf(error) };
  } finally {
    await connection.close();
  }
}
