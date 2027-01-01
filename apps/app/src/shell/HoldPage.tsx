import { useEffect } from 'react';
import { useBackGuard } from './backGesture';

/**
 * While it is rendered, what is on screen would be lost by leaving: the browser asks before the
 * page closes or reloads, and the system Back is answered here (`useBackAnswer`) instead of
 * going to the page before.
 */
export function HoldPage() {
  useBackGuard();
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => {
      window.removeEventListener('beforeunload', ask);
    };
  }, []);
  return null;
}
