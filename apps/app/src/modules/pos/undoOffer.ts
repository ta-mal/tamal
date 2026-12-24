import { useEffect, useSyncExternalStore } from 'react';
import { UNDO_CHARGE_WINDOW_MS } from '../../local/undoCharge';

/**
 * #1287: the one charge the tablet still offers to undo ("Deshacer cobro"). A cash payment, whole
 * or a part (TM-1319), is offered for `UNDO_CHARGE_WINDOW_MS`, on the Cobrado sheet and on a toast
 * wherever the waiter went after it. Only the latest charge is offered; the window is counted
 * from the payment's own `created_at`, the instant the server counts it from.
 */
export interface UndoOffer {
  orderId: string;
  paymentId: string;
  /** Who took the payment: only that person is offered the undo (a PIN of another person on the tablet is not). */
  by: string;
  /** "Mesa 4" or the folio: what the notices call the bill. */
  label: string;
  /** To open the bill again after the undo. */
  tableId: string | null;
  tableLabel: string | null;
  /** When the payment was taken, in ms. */
  at: number;
  /** True when this payment closed the bill; false for a part payment on a bill still open. */
  closed: boolean;
}

let current: UndoOffer | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function offerUndo(offer: UndoOffer): void {
  current = offer;
  emit();
}

let onSheet = false;

/** The Cobrado sheet shows the button itself while it is up, so the toast stays out of its way. */
export function setUndoOnSheet(shown: boolean): void {
  if (onSheet === shown) return;
  onSheet = shown;
  emit();
}

/** True while the Cobrado sheet carries the button. */
export function useUndoOnSheet(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => onSheet,
  );
}

export function clearUndo(): void {
  if (current === null) return;
  current = null;
  emit();
}

/** The offer that still stands, or null once its window ended. */
export function useUndoOffer(): UndoOffer | null {
  const offer = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => current,
    () => current,
  );
  const at = offer?.at;
  useEffect(() => {
    if (at === undefined) return;
    const timer = window.setTimeout(
      () => {
        if (current?.at === at) clearUndo();
      },
      Math.max(0, at + UNDO_CHARGE_WINDOW_MS - Date.now()),
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [at]);
  return offer !== null && Date.now() - offer.at <= UNDO_CHARGE_WINDOW_MS ? offer : null;
}
