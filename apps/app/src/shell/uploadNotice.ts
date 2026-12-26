import { useSyncExternalStore } from 'react';
import { localSync, onForget } from '../local/store';
import { syncStatus } from '../local/sync';
import { inStep, NO_WATCH, type UploadWatch, watchUploads } from './uploadWatch';

/** How long "Listo: se subieron N pedidos" stays: long enough to read at a glance. */
const NOTICE_MS = 8000;

/**
 * TM-1563: one watch for the whole app, so Mesas and the order screen show the same notice once
 * and a screen opened later does not start counting again. It follows the sync engine.
 */
let watch: UploadWatch = NO_WATCH;
let shown: number | null = null;
/** Un-paired since the last "Al día": what the engine shows may still be the old location's. */
let afterForget = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function tell(): void {
  for (const listener of listeners) listener();
}

function check(): void {
  const state = localSync.getState();
  const status = syncStatus(state);
  // After an un-pair the engine still shows the old location for a moment (its problem, its
  // count) while `forget` empties the database and a new pairing may already run: nothing is
  // counted until the new location is first in step ("Al día", or "No se pudo subir" for what
  // the server refused, TM-1568).
  if (afterForget) {
    if (inStep(status)) afterForget = false;
    watch = NO_WATCH;
    return;
  }
  watch = watchUploads(watch, status, state.outbox);
  // Un-paired: a notice still on screen belongs to the location the tablet left.
  if (status === 'off' && shown !== null) {
    clearTimeout(timer);
    shown = null;
    tell();
    return;
  }
  const next = watch;
  if (next.done === null) return;
  shown = next.done;
  clearTimeout(timer);
  timer = setTimeout(() => {
    shown = null;
    tell();
  }, NOTICE_MS);
  tell();
}

localSync.subscribe(check);

// The tablet left its location: what it counted, and a notice on screen, were that location's.
// Told by `forgetLocal` itself, since a new pairing may start before the engine reads "off".
onForget(() => {
  watch = NO_WATCH;
  afterForget = true;
  clearTimeout(timer);
  if (shown === null) return;
  shown = null;
  tell();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How many orders just went up after waiting with no internet; null: nothing to say. */
export function uploadedNow(): number | null {
  return shown;
}

export function useUploadedNotice(): number | null {
  return useSyncExternalStore(subscribe, uploadedNow);
}
