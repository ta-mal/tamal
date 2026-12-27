/**
 * #1543: the "Lista para servir" taps waiting out their "Deshacer". A tap hides the chip at once,
 * but the `served` mark is saved only after `delayMs`: a set-once fact has no undo once written
 * (Cocina's "Listo" works the same, #1425). Each mark is saved with the commands of the person
 * who tapped, kept at the tap: one who signs in within the window does not take it, and a lock
 * that drops the floor's commands does not lose it. No React here, so it is tested on its own.
 *
 * #1550: each mark carries the time of its tap, not of its save, so a PIN session that ends
 * inside the 5 s still stands behind it on the server. A table with several orders saves each on
 * its own: one that fails does not stop the others, and only its dishes come back.
 */

export interface ServeTarget {
  orderId: string;
  lineIds: string[];
  /** #1685: the REHACERs it serves of a dish a "Rehacer" replaced (`served.data.remake_ids`). */
  remakeIds?: string[] | undefined;
}

/** What a mark needs of the tapper's order commands. */
export interface ServeCommands {
  markServed(
    orderId: string,
    lineIds: readonly string[],
    tappedAt?: number,
    remakeIds?: readonly string[],
  ): Promise<unknown>;
}

export interface ServeQueue {
  /** Holds one tap's marks; they are saved after the delay unless `undo` drops them first. */
  hold(targets: readonly ServeTarget[], by: ServeCommands): number;
  /** "Deshacer": false once the marks were saved (or were never held). */
  undo(key: number): boolean;
  /** The floor is leaving: saves every mark still waiting, each with its own tapper. */
  flush(): void;
}

export function createServeQueue(
  /** Once per tap that did not fully save: the first error and the targets that failed. */
  onFail: (error: unknown, targets: readonly ServeTarget[]) => void,
  delayMs: number,
  now: () => number = Date.now,
): ServeQueue {
  const waiting = new Map<number, { timer: ReturnType<typeof setTimeout>; save: () => void }>();
  let serial = 0;
  return {
    hold(targets, by) {
      serial += 1;
      const key = serial;
      const tappedAt = now();
      const save = () => {
        // `async` turns a throw at once into a rejection, so it cannot stop the other orders.
        void Promise.allSettled(
          targets.map(async (t) => by.markServed(t.orderId, t.lineIds, tappedAt, t.remakeIds)),
        ).then((results) => {
          const failed = targets.filter((_, i) => results[i]?.status === 'rejected');
          const first = results.find((r) => r.status === 'rejected');
          if (first !== undefined) onFail(first.reason, failed);
        });
      };
      const timer = setTimeout(() => {
        waiting.delete(key);
        save();
      }, delayMs);
      waiting.set(key, { timer, save });
      return key;
    },
    undo(key) {
      const held = waiting.get(key);
      if (held === undefined) return false;
      clearTimeout(held.timer);
      waiting.delete(key);
      return true;
    },
    flush() {
      for (const { timer, save } of waiting.values()) {
        clearTimeout(timer);
        save();
      }
      waiting.clear();
    },
  };
}
