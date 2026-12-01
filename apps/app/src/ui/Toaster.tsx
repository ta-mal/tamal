import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Toasts } from './toasts';

/** How long a message stays. Longer when it offers an action, so there is time to take it. */
const STAY_MS = 4000;
const STAY_WITH_ACTION_MS = 8000;

/**
 * Shows the current toast, at the top of the app. Rendered once, by the app's root.
 *
 * The two live regions are always in the page, empty, because a screen reader only announces
 * text that changes inside a region it already knows.
 */
export function Toaster({ toasts }: { toasts: Toasts }) {
  const toast = useSyncExternalStore(toasts.subscribe, toasts.getState);
  // A message is not taken away from under a finger or a keyboard that is on it.
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (toast === null || held) return;
    const stay = toast.action === undefined ? STAY_MS : STAY_WITH_ACTION_MS;
    const timer = setTimeout(() => {
      toasts.dismiss(toast.id);
    }, stay);
    return () => {
      clearTimeout(timer);
    };
  }, [toast, held, toasts]);

  const hold = {
    onPointerEnter: () => {
      setHeld(true);
    },
    onPointerLeave: () => {
      setHeld(false);
    },
    onFocus: () => {
      setHeld(true);
    },
    onBlur: () => {
      setHeld(false);
    },
  };

  const body = toast !== null && (
    <div className={`toast toast-${toast.tone}`} {...hold}>
      <span>{toast.text}</span>
      {toast.action !== undefined && (
        <button
          type="button"
          onClick={() => {
            toast.action?.run();
            toasts.dismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );

  return (
    <div className="toasts">
      <div role="status">{toast?.tone !== 'error' && body}</div>
      <div role="alert">{toast?.tone === 'error' && body}</div>
    </div>
  );
}
