import type { HeldServe } from '../../../local/heldServes';
import { uuidv7 } from '../../../local/orderDocs';
import { stampNow } from '../../../local/serverClock';

/**
 * #1543: the "Lista para servir" taps waiting out their "Deshacer". A tap hides the chip at once,
 * but the `served` mark is saved only after `delayMs`: a set-once fact has no undo once written
 * (Cocina's "Listo" worked the same until #1762). Each mark is saved with the commands of the
 * person who tapped, kept at the tap: one who signs in within the window does not take it, and a
 * lock that drops the floor's commands does not lose it. No React here, so it is tested on its own.
 *
 * #1550: each mark carries the time of its tap, not of its save, so a PIN session that ends
 * inside the 5 s still stands behind it on the server. A table with several orders saves each on
 * its own: one that fails does not stop the others, and only its dishes come back.
 *
 * #1762: each tap is also written down (`keep`, the tablet's own database) before the chip goes,
 * with the tapper and an event id per order, so a tablet that closes within the 5 s saves it when
 * it opens again (`HeldServes`); the record goes once the save settled or "Deshacer" dropped it.
 */

export interface ServeTarget {
  orderId: string;
  lineIds: string[];
  /** #1685: the REHACERs it serves of a dish a "Rehacer" replaced (`served.data.remake_ids`). */
  remakeIds?: string[] | undefined;
}

/** A served mark's ids, its remakes' too: held (and taken) from the tap on. */
export const servedIds = (t: ServeTarget): string[] => [...t.lineIds, ...(t.remakeIds ?? [])];

/**
 * #1762: the orders' marks a tap still makes: an order's mark is left out only when an earlier tap
 * of this floor took every id it names (one still in its "Deshacer", or saved before the floor
 * read it back), so a second tap on the same dishes marks nothing. One that names something new
 * (a ticket that turned ready meanwhile) is made whole, as before #1762: a dish served twice keeps
 * its first `served`, and a mark never names a REHACER without its dish (#1685).
 */
export function untakenTargets(
  targets: readonly ServeTarget[],
  taken: ReadonlySet<string>,
): ServeTarget[] {
  return targets.filter((t) => servedIds(t).some((id) => !taken.has(id)));
}

/** What a mark needs of the tapper's order commands. */
export interface ServeCommands {
  markServed(
    orderId: string,
    lineIds: readonly string[],
    tappedAt?: number,
    remakeIds?: readonly string[],
    /** #1762: the event's id, made at the tap: a second save of it adds nothing. */
    eventId?: string,
  ): Promise<unknown>;
}

/** #1762: where the taps are written down until saved (`heldServes`, which adds the device). */
export interface ServeKeep {
  put(mark: Omit<HeldServe, 'device'>): Promise<void>;
  drop(id: string): Promise<void>;
}

export interface ServeQueue {
  /**
   * Holds one tap's marks; they are saved after the delay unless `undo` drops them first. `who`:
   * the tapper's staff id, with which the tap is written down (`keep`) first: the key comes once
   * it is, and only then should anything show. A tap that cannot be written down (a window that
   * keeps no data) is still held, as before #1762.
   */
  hold(targets: readonly ServeTarget[], by: ServeCommands, who?: string): Promise<number>;
  /**
   * "Deshacer": false once the marks were saved (or were never held). True only once the tap's
   * written-down record is struck out (#1762); one that cannot be is saved now, and false.
   */
  undo(key: number): Promise<boolean>;
  /** The floor is leaving: saves every mark still waiting, each with its own tapper. */
  flush(): void;
}

export function createServeQueue(
  /** Once per tap that did not fully save: the first error and the targets that failed. */
  onFail: (error: unknown, targets: readonly ServeTarget[]) => void,
  delayMs: number,
  // TM-2153: the tap is dated on the clock of its PIN session's `started_at`
  now: () => number = stampNow,
  keep?: ServeKeep,
  page = '',
): ServeQueue {
  const waiting = new Map<
    number,
    { timer: ReturnType<typeof setTimeout>; save: () => void; record: string | null }
  >();
  let serial = 0;
  // Taps being written down, and those of them the floor left meanwhile (saved once written).
  const writing = new Set<number>();
  const leftWhileWriting = new Set<number>();
  return {
    async hold(targets, by, who) {
      serial += 1;
      const key = serial;
      const tappedAt = now();
      const marks = targets.map((t) => ({ ...t, eventId: uuidv7(tappedAt) }));
      // Written down first: a tablet that closes from here on still saves the tap.
      let record: string | null = null;
      if (keep !== undefined && who !== undefined) {
        const id = uuidv7(tappedAt);
        writing.add(key);
        try {
          await keep.put({ id, page, by: who, tappedAt, targets: marks.map((m) => ({ ...m })) });
          record = id;
        } catch {
          // Not written down (a window that keeps no data): held in memory, as before #1762.
        } finally {
          writing.delete(key);
        }
      }
      const save = () => {
        // `async` turns a throw at once into a rejection, so it cannot stop the other orders.
        void Promise.allSettled(
          marks.map(async (t) =>
            by.markServed(t.orderId, t.lineIds, tappedAt, t.remakeIds, t.eventId),
          ),
        ).then(async (results) => {
          const failed = targets.filter((_, i) => results[i]?.status === 'rejected');
          const first = results.find((r) => r.status === 'rejected');
          if (first !== undefined) onFail(first.reason, failed);
          // Saved or failed (the failure shows): either way not saved again at the next start.
          if (record !== null) await keep?.drop(record).catch(() => undefined);
        });
      };
      // The floor left while the tap was being written down: saved now, like the others.
      if (leftWhileWriting.delete(key)) {
        save();
        return key;
      }
      const timer = setTimeout(() => {
        waiting.delete(key);
        save();
      }, delayMs);
      waiting.set(key, { timer, save, record });
      return key;
    },
    async undo(key) {
      const held = waiting.get(key);
      if (held === undefined) return false;
      clearTimeout(held.timer);
      waiting.delete(key);
      if (held.record === null || keep === undefined) return true;
      // Struck out before the chip comes back: else the next start would save a tap taken back.
      try {
        // TODO: #1801 a time limit on the drop, then the refused path below.
        await keep.drop(held.record);
        return true;
      } catch {
        // Still written down, so the next start would save it: saved now, "Deshacer" refused.
        held.save();
        return false;
      }
    },
    flush() {
      for (const key of writing) leftWhileWriting.add(key);
      for (const { timer, save } of waiting.values()) {
        clearTimeout(timer);
        save();
      }
      waiting.clear();
    },
  };
}
