import { isApiError, type Order, type PushResponse } from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import { forgetBatch, MAX_ORDERS_IN_A_PUSH, nextBatch, settle } from './outbox';

/**
 * One push cycle: sends what waits in the outbox, batch after batch (contract 5.3, rule 9). The
 * sync engine runs it in its own lane, before every pull and every snapshot, never beside them,
 * so an order is never in two requests at once and an older copy never lands after a newer one.
 *
 * Anything can be cut anywhere. Before the request, nothing was sent. Between the request and
 * `settle` (no answer, a killed app), the same batch goes again under the same key and the
 * server merges by id: a repeat changes nothing. After `settle` there is nothing to repeat.
 */

/** The call the push makes, so tests can answer it without HTTP. */
export interface PushApi {
  push(locationId: string, orders: Order[], key: string): Promise<PushResponse>;
}

/** What a cycle that did not throw says. */
export interface PushCycle {
  /** Orders the server refused for this device or location: they stay waiting. */
  misplaced: number;
  /** Orders this cycle could not settle (misplaced, unanswered, too large alone), still waiting. */
  stuck: string[];
  /** The refused ones among them. */
  misplacedIds: string[];
}

/** What the engine hands a cycle and reads back even when the cycle throws. */
export interface PushOptions {
  /** Orders still in their own pause: left out of this cycle. */
  paused?: ReadonlySet<string>;
  /** Filled as the cycle goes, so an error that ends it does not lose the count. */
  tally?: { misplaced: number };
}

/** Batches in one cycle; what is left goes in the next, after a pull. */
const MOST_BATCHES = 20;

/**
 * A push the server answered without confirming or refusing any of its orders: refused for
 * where it came from (`wrong_device`, `wrong_location`, a pairing problem), an outcome this app
 * does not know, or no answer for them. They stay waiting, and the engine backs off instead of
 * sending the same orders again and again.
 */
export class StalledPushError extends Error {
  constructor(
    readonly misplaced: number,
    readonly unanswered: number,
  ) {
    super(
      `a push confirmed nothing: ${String(misplaced)} refused for this device or location, ${String(unanswered)} unanswered`,
    );
  }
}

/**
 * Sends every waiting order of `locationId`, or throws what stopped it (the network, the
 * server, a `422`), with the batch on its way kept for the next try under the same key. No
 * error of the whole push marks an order: a `422` is the envelope's (every local order has a
 * readable id, contract 5.2), so it is a bug of the app or the server, and the engine waits and
 * tries again. Only a document the server answers `rejected` (`invalid`) is marked (`settle`).
 *
 * - A push too large (`413`, the server's or a proxy's) is halved, down to one order; one order
 *   alone too large waits.
 * - A key the server says it saw with other documents (`409`) is dropped for a new one, once a
 *   cycle; a second one waits like a server failure.
 * - An order the push could not settle (refused for the device or location, unanswered, or one
 *   alone too large) is skipped for the rest of the cycle, so it never holds back newer ones.
 * - A cycle that confirmed and refused nothing, with orders skipped, ends in `StalledPushError`
 *   (or the `413`, when that was the cause).
 * - `stopped` true (un-paired, paired again) ends the cycle between two pushes.
 *
 * Returns how many orders were refused for the device or location (`misplaced`), for the engine
 * to show, since a cycle that got others through looks like a clean one.
 */
export async function pushOutbox(
  db: LocalDb,
  api: PushApi,
  locationId: string,
  now: () => number,
  stopped: () => boolean = () => false,
  options: PushOptions = {},
): Promise<PushCycle> {
  let limit = MAX_ORDERS_IN_A_PUSH;
  let conflicts = 0;
  const skip = new Set<string>(options.paused);
  const stuck = new Set<string>();
  const misplacedIds = new Set<string>();
  let progress = 0;
  let misplaced = 0;
  let unanswered = 0;
  let tooLargeAlone: unknown = null;
  for (let round = 0; round < MOST_BATCHES && !stopped(); round += 1) {
    const batch = await nextBatch(db, locationId, now(), limit, skip);
    if (batch === null) break;
    let answer: PushResponse;
    try {
      answer = await api.push(locationId, batch.orders, batch.key);
    } catch (error) {
      if (!isApiError(error)) throw error;
      const tooLarge = error.status === 413 || error.code === 'payload_too_large';
      if (tooLarge && batch.orders.length > 1) {
        limit = Math.max(1, Math.floor(batch.orders.length / 2));
        continue;
      }
      if (tooLarge) {
        for (const each of batch.sent) {
          skip.add(each.id);
          stuck.add(each.id);
        }
        tooLargeAlone = error;
        if (!batch.more) break;
        continue;
      }
      if (error.code === 'idempotency_conflict') {
        await forgetBatch(db);
        conflicts += 1;
        if (conflicts === 1) continue;
      }
      throw error;
    }
    const report = await settle(db, batch, answer.results);
    progress += report.confirmed + report.refused;
    misplaced += report.misplaced;
    for (const id of report.misplacedIds) misplacedIds.add(id);
    unanswered += report.unanswered;
    if (options.tally) options.tally.misplaced = misplaced;
    for (const id of report.stuck) {
      skip.add(id);
      stuck.add(id);
    }
    // `wrong_device` is the whole device's: the next push would be refused too. A
    // `wrong_location` is per document, so newer orders may still get through.
    if (report.wrongDevice > 0 && report.wrongDevice === batch.sent.length) break;
    if (!batch.more) break;
  }
  if (stopped() || progress > 0 || stuck.size === 0) {
    return { misplaced, misplacedIds: [...misplacedIds], stuck: [...stuck] };
  }
  if (tooLargeAlone !== null) throw tooLargeAlone as Error;
  throw new StalledPushError(misplaced, unanswered);
}
