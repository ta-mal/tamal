import { useSyncExternalStore } from 'react';
import { localSync } from '../local/store';
import { syncStatus } from '../local/sync';
import { NO_WATCH, type UploadWatch, watchUploads } from './uploadWatch';

/** How long "Listo: se subieron N pedidos" stays: long enough to read at a glance. */
const NOTICE_MS = 8000;

/**
 * TM-1563: one watch for the whole app, so Mesas and the order screen show the same notice once
 * and a screen opened later does not start counting again. It follows the sync engine.
 */
let watch: UploadWatch = NO_WATCH;
let shown: number | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function tell(): void {
  for (const listener of listeners) listener();
}

function check(): void {
  const state = localSync.getState();
  const status = syncStatus(state);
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

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How many orders just went up after waiting with no internet; null: nothing to say. */
export function useUploadedNotice(): number | null {
  return useSyncExternalStore(subscribe, () => shown);
}
