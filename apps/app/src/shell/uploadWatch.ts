import type { SyncStatus } from '../local/sync';

export interface UploadWatch {
  /** The most orders seen waiting since the device lost its connection. Zero: none. */
  watch: number;
  /** Set once, when those orders went up and the data is in step again: how many. */
  done: number | null;
}

/**
 * TM-1563: whether orders kept with no internet just went up. Orders are counted while the
 * status is "offline" (and while they still wait after it); the notice comes once, when nothing
 * waits and the status is "Al día". An order sent while all is well never starts a watch.
 */
export function watchUploads(watch: number, status: SyncStatus, waiting: number): UploadWatch {
  if (status === 'offline' || watch > 0) {
    if (watch > 0 && waiting === 0 && status === 'upToDate') return { watch: 0, done: watch };
    return { watch: Math.max(watch, waiting), done: null };
  }
  return { watch: 0, done: null };
}
