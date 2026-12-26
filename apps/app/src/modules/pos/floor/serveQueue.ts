/**
 * #1543: the "Lista para servir" taps waiting out their "Deshacer". A tap hides the chip at once,
 * but the `served` mark is saved only after `delayMs`: a set-once fact has no undo once written
 * (Cocina's "Listo" works the same, #1425). Each mark is saved with the commands of the person
 * who tapped, kept at the tap: one who signs in within the window does not take it, and a lock
 * that drops the floor's commands does not lose it. No React here, so it is tested on its own.
 */

export interface ServeTarget {
  orderId: string;
  lineIds: string[];
}

/** What a mark needs of the tapper's order commands. */
export interface ServeCommands {
  markServed(orderId: string, lineIds: readonly string[]): Promise<unknown>;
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
  onFail: (error: unknown, targets: readonly ServeTarget[]) => void,
  delayMs: number,
): ServeQueue {
  const waiting = new Map<number, { timer: ReturnType<typeof setTimeout>; save: () => void }>();
  let serial = 0;
  return {
    hold(targets, by) {
      serial += 1;
      const key = serial;
      const save = () => {
        void (async () => {
          for (const t of targets) await by.markServed(t.orderId, t.lineIds);
        })().catch((error: unknown) => {
          onFail(error, targets);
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
