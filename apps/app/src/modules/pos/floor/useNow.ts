import { useEffect, useState } from 'react';

/**
 * The device's clock, read again every `stepMs` and whenever the app comes back to the front.
 * For what is shown as time passed ("25 min"): one timer for the screen, not one per table.
 */
export function useNow(stepMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
    };
    const timer = setInterval(tick, stepMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [stepMs]);
  return now;
}
