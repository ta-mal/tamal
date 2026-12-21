import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The mock has one location that every spec shares. A spec that changes a setting of it (quick
 * notes, seats) takes this lock, so Chromium and Firefox, which run at once, do not change it under
 * each other. The lock is a folder: making it is atomic. One left behind by a run that died is
 * taken over after two minutes. A test that waits for the lock sets a timeout that covers the wait.
 */
const LOCK = path.join(os.tmpdir(), 'tamal-e2e-location-setting.lock');
const STALE_MS = 120_000;

export async function withLocationLock<T>(work: () => Promise<T>): Promise<T> {
  const giveUp = Date.now() + 110_000;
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
  try {
    return await work();
  } finally {
    fs.rmSync(LOCK, { recursive: true, force: true });
  }
}
