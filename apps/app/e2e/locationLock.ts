import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The mock has one location that every spec shares. A spec that changes a setting of it (quick
 * notes, seats) takes this lock, so Chromium and Firefox, which run at once, do not change it under
 * each other. The lock is a folder: making it is atomic. A test that waits for the lock sets a
 * timeout that covers the wait.
 * #1754: a holder touches the folder every 20 s while it works (tests hold it for up to five
 * minutes), so a long test's lock is never taken for a dead one's and its setting changed under
 * it. One that missed three beats was left by a run that died, and is taken over. A waiter waits
 * as long as the longest hold; its own test's timeout ends the wait sooner.
 * TODO: #1778 a dead lock seen by two waiters at once; a timed-out holder's reset of the setting.
 */
const LOCK = path.join(os.tmpdir(), 'tamal-e2e-location-setting.lock');
const BEAT_MS = 20_000;
const STALE_MS = 3 * BEAT_MS;
const MOST_HELD_MS = 300_000;

export async function withLocationLock<T>(work: () => Promise<T>): Promise<T> {
  const giveUp = Date.now() + MOST_HELD_MS;
  for (;;) {
    try {
      fs.mkdirSync(LOCK);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const made = fs.statSync(LOCK, { throwIfNoEntry: false });
      if (made !== undefined && Date.now() - made.mtimeMs > STALE_MS) {
        fs.rmSync(LOCK, { recursive: true, force: true });
      } else if (Date.now() > giveUp) {
        throw new Error('The location lock did not free up.', { cause: error });
      } else {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }
  // Never past the longest test's time limit: a holder that never ended frees it as before.
  const stopAt = Date.now() + MOST_HELD_MS;
  const beat = setInterval(() => {
    if (Date.now() > stopAt) {
      clearInterval(beat);
      return;
    }
    const now = new Date();
    try {
      fs.utimesSync(LOCK, now, now);
    } catch {
      // gone: taken over after all; the test's own checks say what went wrong
    }
  }, BEAT_MS);
  beat.unref();
  try {
    return await work();
  } finally {
    clearInterval(beat);
    fs.rmSync(LOCK, { recursive: true, force: true });
  }
}
