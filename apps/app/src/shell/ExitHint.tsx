import { useEffect, useRef, useState } from 'react';
import { S } from '../strings';
import { EXIT_WINDOW_MS, onExitHint } from './backGesture';
import '../modules/pos/floor.css';

/**
 * TM-2140: "Toca Atrás otra vez para salir", shown for as long as a second Back still leaves
 * (the first system Back on Mesas, Cocina or Mi turno).
 */
export function ExitHint() {
  const [shown, setShown] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const stop = onExitHint(() => {
      setShown(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        setShown(false);
      }, EXIT_WINDOW_MS);
    });
    return () => {
      stop();
      window.clearTimeout(timer.current);
    };
  }, []);
  // The live region stays mounted and empty: a screen reader announces what is added to it.
  return (
    <div className="pos-toasts is-exit" role="status" data-testid="exit-hint">
      {shown && <p className="pos-toast">{S.shell.exitHint}</p>}
    </div>
  );
}
