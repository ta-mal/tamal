import { useEffect } from 'react';

/** Lock after 3 minutes without a touch (proposed with PR #263; both founders to confirm). */
export const IDLE_MS = 3 * 60_000;
/** Lock when the app comes back after a minute out of sight. */
export const HIDDEN_MS = 60_000;

/** Calls `onIdle` after `IDLE_MS` without a touch or a key, or on return after `HIDDEN_MS` away. */
export function useIdleLock(active: boolean, onIdle: () => void): void {
  useEffect(() => {
    if (!active) return;
    let timer = window.setTimeout(onIdle, IDLE_MS);
    let hiddenAt: number | null = null;
    const touched = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(onIdle, IDLE_MS);
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt !== null && Date.now() - hiddenAt >= HIDDEN_MS) onIdle();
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
