/**
 * Locks a PIN session that was left alone: nobody touched the device for a while, or the app
 * was out of sight for a while (another app in front, the screen off).
 *
 * A shared tablet on a counter is picked up by whoever passes. Without this, the next person
 * would sell, void and open the drawer as the last one. Locking loses nothing: an order lives
 * in the local database from the first tap, and the person finds it again after their PIN.
 *
 * Time is measured with two clocks and the LONGER of the two counts. The wall clock keeps
 * counting while the tablet sleeps, and the forward-only clock cannot be set back by someone
 * in the tablet's settings. Fooling one is not enough to keep a session open.
 */

/** No touch and no key for this long: lock. The founders choose the number (doc, section 6). */
export const IDLE_LOCK_MS = 3 * 60_000;
/** Out of sight for this long: lock when it comes back. */
export const BACKGROUND_LOCK_MS = 60_000;
/** How often the idle time is looked at. A lock is at most this late. */
const TICK_MS = 5_000;

/** What counts as "someone is here". Moving a mouse over the window does not. */
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

export interface AutoLockOptions {
  /** True while a session that must lock is open: a PIN session. */
  isLockable: () => boolean;
  lock: () => void;
  idleMs?: number;
  backgroundMs?: number;
  /** The wall clock. */
  now?: () => number;
  /** A clock that only moves forward and cannot be set. */
  mono?: () => number;
  /** Where the taps and keys arrive, and where the page says it was hidden. */
  target?: EventTarget;
  isHidden?: () => boolean;
}

export interface AutoLock {
  start: () => () => void;
  /** Someone just did something that is not a tap on the page: a sign-in, a scan. */
  touch: () => void;
}

interface Instant {
  wall: number;
  mono: number;
}

export function createAutoLock(options: AutoLockOptions): AutoLock {
  const idleMs = options.idleMs ?? IDLE_LOCK_MS;
  const backgroundMs = options.backgroundMs ?? BACKGROUND_LOCK_MS;
  const now = options.now ?? Date.now;
  const mono = options.mono ?? (() => performance.now());
  const isHidden = options.isHidden ?? (() => document.visibilityState === 'hidden');

  const instant = (): Instant => ({ wall: now(), mono: mono() });
  /** The longer of what the two clocks say has passed. */
  const since = (then: Instant): number => Math.max(now() - then.wall, mono() - then.mono);

  let lastActivity = instant();
  let hiddenAt: Instant | null = null;

  function touch(): void {
    lastActivity = instant();
  }

  function look(): void {
    if (!options.isLockable()) {
      // Nobody to lock. The next session starts its own count.
      lastActivity = instant();
      return;
    }
    if (since(lastActivity) >= idleMs) options.lock();
  }

  function onVisibility(): void {
    if (isHidden()) {
      hiddenAt ??= instant();
      return;
    }
    const away = hiddenAt === null ? 0 : since(hiddenAt);
    hiddenAt = null;
    if (options.isLockable() && away >= backgroundMs) options.lock();
    else look();
  }

  return {
    touch,

    start() {
      const target = options.target ?? window;
      const visibilityTarget = options.target ?? document;
      touch();
      for (const name of ACTIVITY_EVENTS) {
        target.addEventListener(name, touch, { capture: true, passive: true });
      }
      visibilityTarget.addEventListener('visibilitychange', onVisibility);
      const timer = setInterval(look, TICK_MS);
      return () => {
        clearInterval(timer);
        for (const name of ACTIVITY_EVENTS) {
          target.removeEventListener(name, touch, { capture: true });
        }
        visibilityTarget.removeEventListener('visibilitychange', onVisibility);
      };
    },
  };
}
