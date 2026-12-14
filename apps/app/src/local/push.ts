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

/** Batches in one cycle; what is left goes in the next, after a pull. */
const MOST_BATCHES = 20;

/**
 * The server stored nothing of some orders because of where the push came from
 * (`wrong_device`, `wrong_location`): a pairing problem, not a bad order. They stay waiting.
 */
export class MisplacedPushError extends Error {
  constructor(readonly count: number) {
    super(`${String(count)} orders were refused for this device or location; they stay waiting`);
  }
}

/**
 * Sends every waiting order of `locationId`, or throws what stopped it (the network, the
 * server, a `422`), with the batch on its way kept for the next try under the same key. No
 * error of the whole push marks an order: a `422` is the envelope's (every local order has a
 * readable id, contract 5.2), so it is a bug of the app or the server, and the engine waits and
 * tries again. Only a document the server answers `rejected` (`invalid`) is marked (`settle`).
 *
 * - A push too large (`413`) is halved, down to one order; one order alone too large waits.
 * - A key the server says it saw with other documents (`409`) is dropped for a new one.
 * - `stopped` true (un-paired, paired again) ends the cycle between two pushes.
 */
export async function pushOutbox(
  db: LocalDb,
  api: PushApi,
  locationId: string,
  now: () => number,
  stopped: () => boolean = () => false,
): Promise<void> {
  let limit = MAX_ORDERS_IN_A_PUSH;
  for (let round = 0; round < MOST_BATCHES && !stopped(); round += 1) {
    const batch = await nextBatch(db, locationId, now(), limit);
    if (batch === null) return;
    let answer: PushResponse;
    try {
      answer = await api.push(locationId, batch.orders, batch.key);
    } catch (error) {
      if (!isApiError(error)) throw error;
      if (error.code === 'payload_too_large' && batch.orders.length > 1) {
        limit = Math.max(1, Math.floor(batch.orders.length / 2));
        continue;
      }
      if (error.code === 'idempotency_conflict') {
        await forgetBatch(db);
        continue;
      }
      throw error;
    }
    const report = await settle(db, batch, answer.results);
    if (report.misplaced > 0) throw new MisplacedPushError(report.misplaced);
    if (!batch.more) return;
  }
}
