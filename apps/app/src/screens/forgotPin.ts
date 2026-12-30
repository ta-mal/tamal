import type { Tries } from '../pin/throttle';
import { S } from '../strings';

/** From this many wrong PINs in a row the lock screen says what to do with a forgotten one. */
export const FORGOT_FROM = 2;

/** #2190: the warning of what one more wrong PIN costs (null: nothing to warn of). */
export function nextWaitLine(nextMs: number): string | null {
  return nextMs > 0 ? S.lock.nextWait(Math.max(1, Math.round(nextMs / 60_000))) : null;
}

/**
 * #1990 (proposed, recommended default, waiter loop r97): what the lock screen says to a person who
 * may have forgotten their PIN. From the second wrong PIN, to ask a manager for a new one; during
 * the wait, how long the whole wait is (1 min, then 2, 4, 8, 15) and the same way out. Generic:
 * it names no PIN and no one else.
 */
export function forgotPinLine(tries: Tries, waitLeftMs: number): string | null {
  if (waitLeftMs > 0) return S.lock.forgotWait(Math.max(1, Math.round(tries.waitMs / 60_000)));
  return tries.wrong >= FORGOT_FROM ? S.lock.forgot : null;
}
