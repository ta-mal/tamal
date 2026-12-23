import { useEffect } from 'react';

/** Lock after 3 minutes without a touch (proposed with PR #263; both founders to confirm). */
export const IDLE_MS = 3 * 60_000;
/** Lock when the app comes back after a minute out of sight. */
export const HIDDEN_MS = 60_000;

/**
 * Calls `onIdle` after `IDLE_MS` without a touch or a key, or on return after `HIDDEN_MS` away.
 * While `exempt()` says so (Cocina, TM-1450) the lock is skipped and the wait starts again, so a
 * person who leaves that place without a touch is locked `IDLE_MS` later.
 */
export function useIdleLock(active: boolean, onIdle: () => void, exempt: () => boolean): void {
  useEffect(() => {
    if (!active) return;
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (exempt()) arm();
        else onIdle();
      }, IDLE_MS);
    };
    arm();
    let hiddenAt: number | null = null;
    const touched = arm;
    const visibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt !== null && Date.now() - hiddenAt >= HIDDEN_MS && !exempt()) onIdle();
      else hiddenAt = null;
    };
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    events.forEach((e) => {
      window.addEventListener(e, touched, { passive: true });
    });
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => {
        window.removeEventListener(e, touched);
      });
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [active, onIdle]);
}
