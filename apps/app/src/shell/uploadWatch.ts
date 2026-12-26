import type { SyncStatus } from '../local/sync';

export interface UploadWatch {
  /** The most orders seen waiting since the device lost its connection. Zero: no watch. */
  watch: number;
  /** Orders the server had refused when the watch started: a refusal since is not "went up". */
  refusedAtStart: number;
  /** Set once, when those orders went up and the data is in step again: how many. */
  done: number | null;
}

export const NO_WATCH: UploadWatch = { watch: 0, refusedAtStart: 0, done: null };

/**
 * TM-1563: whether orders kept with no internet just went up. Orders are counted while the
 * status is "offline" (and while they still wait after it); the notice comes once, when nothing
 * waits and the status is "Al día", for the orders the server took (those it refused since the
 * watch started are not counted; none taken, no notice). An order sent while all is well never
 * starts a watch. Sync off (un-paired: `forget` keeps the orders on the device as another
 * location's) ends the watch with nothing said, so a later pairing never says they went up.
 */
export function watchUploads(
  prev: UploadWatch,
  status: SyncStatus,
  outbox: { waiting: number; refused: number },
): UploadWatch {
  if (status === 'off') return NO_WATCH;
  if (prev.watch === 0) {
    if (status !== 'offline' || outbox.waiting === 0) return NO_WATCH;
    return { watch: outbox.waiting, refusedAtStart: outbox.refused, done: null };
  }
  if (outbox.waiting === 0 && status === 'upToDate') {
    const went = prev.watch - Math.max(0, outbox.refused - prev.refusedAtStart);
    return { ...NO_WATCH, done: went > 0 ? went : null };
  }
  // TODO: #1568 count each order, not the most waiting at once.
  return { ...prev, watch: Math.max(prev.watch, outbox.waiting), done: null };
}
