import { useEffect, useSyncExternalStore } from 'react';
import { stampNow } from '../../local/serverClock';
import { UNDO_CHARGE_WINDOWS_MS } from '../../local/undoCharge';

/**
 * #1287: the one charge the tablet still offers to undo ("Deshacer cobro"). A cash payment, whole
 * or a part (TM-1319), is offered for its window, on the Cobrado sheet and on a toast wherever
 * the waiter went after it; a card payment (#1610) for its own longer window, on the Cobrado
 * sheet only, until "Listo". Only the latest charge is offered; the window is counted from the
 * payment's own `created_at`, the instant the server counts it from.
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
  /** #1610: the payment's method; a card is offered on the Cobrado sheet only. Cash when left out. */
  method?: keyof typeof UNDO_CHARGE_WINDOWS_MS;
}

/** How long `offer` stands after its payment, in ms. */
export function offerWindowMs(offer: Pick<UndoOffer, 'method'>): number {
  return UNDO_CHARGE_WINDOWS_MS[offer.method ?? 'cash'];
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
  const windowMs = offer === null ? 0 : offerWindowMs(offer);
  useEffect(() => {
    if (at === undefined) return;
    const timer = window.setTimeout(
      () => {
        if (current?.at === at) clearUndo();
      },
      Math.max(0, at + windowMs - stampNow()),
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [at, windowMs]);
  return offer !== null && offerStands(offer) ? offer : null;
}

/**
 * Whether `offer` is still inside its window. TM-2153: `at` is the payment's `created_at`, on the
 * clock the tablet stamps with (`stampNow`), so the window is counted on that clock too.
 */
export function offerStands(offer: UndoOffer, nowMs: number = stampNow()): boolean {
  return nowMs - offer.at <= offerWindowMs(offer);
}
