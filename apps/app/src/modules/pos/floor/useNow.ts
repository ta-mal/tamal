import { useEffect, useState } from 'react';
import { onServerClock } from '../../../local/serverClock';

/**
 * Now on the server's clock as this tablet knows it, read again every `stepMs` and whenever the
 * app comes back to the front. For what is shown as time passed ("25 min"): one timer for the
 * screen, not one per table. TM-2153: the facts it is compared with are stamped on the server's
 * clock (every tablet stamps with its gap), so the callers never convert it again.
 */
export function useNow(stepMs = 30_000): number {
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
