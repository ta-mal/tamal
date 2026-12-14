import { isApiError, type Order, type PushResponse } from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import { forgetBatch, MAX_ORDERS_IN_A_PUSH, nextBatch, refuseBatch, settle } from './outbox';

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
 * Sends every waiting order of `locationId`, or throws what stopped it (the network, the
 * server), with the batch on its way kept for the next try under the same key.
 *
 * - A `422` or a push too large is narrowed down by halving the batch; the one order still
 *   refused alone is marked (`refuseBatch`): a bug to report, never a sale to drop, and the
 *   rest still goes.
 * - A key the server says it saw with other documents (`409`) is dropped for a new one.
 */
export async function pushOutbox(
  db: LocalDb,
  api: PushApi,
  locationId: string,
  now: () => number,
): Promise<void> {
  let limit = MAX_ORDERS_IN_A_PUSH;
  for (let round = 0; round < MOST_BATCHES; round += 1) {
    const batch = await nextBatch(db, locationId, now(), limit);
    if (batch === null) return;
    let answer: PushResponse;
    try {
      answer = await api.push(locationId, batch.orders, batch.key);
    } catch (error) {
      if (!isApiError(error)) throw error;
      if (error.status === 422 || error.code === 'payload_too_large') {
        if (batch.orders.length > 1) {
          limit = Math.max(1, Math.floor(batch.orders.length / 2));
        } else {
          await refuseBatch(db, batch, error.code);
        }
        continue;
      }
      if (error.code === 'idempotency_conflict') {
        await forgetBatch(db);
        continue;
      }
      throw error;
    }
    await settle(db, batch, answer.results);
    if (!batch.more) return;
  }
}
