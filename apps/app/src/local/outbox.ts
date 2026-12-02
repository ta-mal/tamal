import type { PushRequest, PushResult } from '@tamal/api-client';
import { type Core, tags } from './core';
import { DOCUMENT_TABLE, type DocumentEntity, stored, type Stored } from './rows';

/**
 * The pending queue, for the push loop of #143.
 *
 * Every command of the write layer leaves a row here, in the transaction that saved the
 * change: which document, and at which revision. A row means "the server has not confirmed
 * this revision". There is one row per document however many times it changed, because a push
 * sends the whole document (contract section 5.3, rule 9).
 *
 * The loop that sends them is not here. It needs three things from this file:
 *
 *   const batch = await outbox.next();                 // what to send, within one push's limits
 *   const answer = await api.call('pushPosChanges', { body: { ...batch.request, ... } });
 *   await outbox.settle(batch.sent, answer.results);   // confirmed rows go away
 *
 * and `outbox.attempted(batch.sent)` when the server could not be reached. `settle` only
 * removes a row whose revision is still the one that was sent: a document that changed again
 * while the push was on its way stays pending, with nothing for the loop to remember.
 */

/** One document that was sent: enough to match the server's answer to what is waiting. */
export interface SentDocument {
  entity: DocumentEntity;
  id: string;
  /** The revision that was sent. */
  rev: number;
}

export interface PushBatch {
  /** The documents of one push, as the contract wants them: at most 50, 200 and 200. */
  request: Required<Pick<PushRequest, 'shifts' | 'orders' | 'cash_movements'>>;
  sent: SentDocument[];
  /** True when more is waiting than one push carries: push again after this one. */
  more: boolean;
}

/** The most one push may carry (`PushRequest`). */
const LIMITS: Readonly<Record<DocumentEntity, number>> = {
  shift: 50,
  order: 200,
  cash_movement: 200,
};

export interface Outbox {
  /**
   * The next documents to push: the ones whose change has waited longest first, shifts before
   * orders before cash movements (the server reads a push in that order, and a shift must not
   * arrive after what points at it). Documents the server refused are left out until they
   * change again.
   */
  next(): Promise<PushBatch>;
  /**
   * What the server answered. `applied`, `merged` and `unchanged` confirm the revision that
   * was sent. `rejected` is kept, with the server's message, and is not sent again until the
   * document changes: it is a bug to report, never a sale to drop.
   */
  settle(sent: readonly SentDocument[], results: readonly PushResult[]): Promise<void>;
  /** The push did not reach the server, or the server failed: the rows stay, counted. */
  attempted(sent: readonly SentDocument[]): Promise<void>;
  /**
   * The server answered that the push itself is not valid (a `422`): a bug in the app. The
   * rows stay and are marked, so the loop does not send the same push for ever.
   */
  refuse(sent: readonly SentDocument[], message: string): Promise<void>;
}

export function createOutbox(core: Core): Outbox {
  async function waiting<E extends DocumentEntity>(
    entity: E,
  ): Promise<{ sent: SentDocument[]; docs: Stored[E][]; more: boolean }> {
    const limit = LIMITS[entity];
    return core.read({
      key: ['outbox', 'next', entity],
      tags: [tags.outbox],
      run: async (db) => {
        const rows = await db.query(
          `SELECT o.id, o.rev, d.doc FROM outbox o JOIN ${DOCUMENT_TABLE[entity]} d ON d.id = o.id
            WHERE o.entity = ? AND o.error IS NULL ORDER BY o.since_ms, o.id LIMIT ?`,
          [entity, limit + 1],
        );
        const page = rows.slice(0, limit);
        return {
          sent: page.map((row) => ({ entity, id: String(row.id), rev: Number(row.rev) })),
          docs: page.map((row) => stored(entity, row.doc)),
          more: rows.length > limit,
        };
      },
    });
  }

  return {
    async next() {
      const shifts = await waiting('shift');
      const orders = await waiting('order');
      const cash = await waiting('cash_movement');
      return {
        request: { shifts: shifts.docs, orders: orders.docs, cash_movements: cash.docs },
        sent: [...shifts.sent, ...orders.sent, ...cash.sent],
        more: shifts.more || orders.more || cash.more,
      };
    },

    settle(sent, results) {
      return core.write((tx) => {
        const revOf = new Map(sent.map((each) => [`${each.entity}:${each.id}`, each.rev]));
        for (const result of results) {
          const rev = revOf.get(`${result.entity}:${result.id}`);
          if (rev === undefined) continue; // an answer for something this push did not send
          if (result.outcome === 'rejected') {
            tx.add({
              sql: `UPDATE outbox SET error = ?, attempts = attempts + 1
                    WHERE entity = ? AND id = ? AND rev = ?`,
              params: [result.message ?? 'rejected', result.entity, result.id, rev],
            });
          } else {
            tx.add({
              sql: `DELETE FROM outbox WHERE entity = ? AND id = ? AND rev = ?`,
              params: [result.entity, result.id, rev],
            });
          }
        }
        if (tx.pending() > 0) tx.touch(tags.outbox);
        return Promise.resolve();
      });
    },

    attempted(sent) {
      return core.write((tx) => {
        for (const each of sent) {
          tx.add({
            sql: `UPDATE outbox SET attempts = attempts + 1 WHERE entity = ? AND id = ? AND rev = ?`,
            params: [each.entity, each.id, each.rev],
          });
        }
        return Promise.resolve();
      });
    },

    refuse(sent, message) {
      return core.write((tx) => {
        for (const each of sent) {
          tx.add({
            sql: `UPDATE outbox SET error = ?, attempts = attempts + 1
                  WHERE entity = ? AND id = ? AND rev = ?`,
            params: [message, each.entity, each.id, each.rev],
          });
        }
        if (tx.pending() > 0) tx.touch(tags.outbox);
        return Promise.resolve();
      });
    },
  };
}
