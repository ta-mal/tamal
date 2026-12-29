import { useEffect, useState } from 'react';
import { onServerClock } from '../../../local/serverClock';

/**
 * The device's clock, read again every `stepMs` and whenever the app comes back to the front.
 * For what is shown as time passed ("25 min"): one timer for the screen, not one per table.
 */
export function useNow(stepMs = 30_000): number {
  // TM-2153: facts are stamped on the server's clock, so the time passed since them is read on it.
  const [now, setNow] = useState(() => onServerClock(Date.now()));
  useEffect(() => {
    const tick = () => {
      setNow(onServerClock(Date.now()));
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
