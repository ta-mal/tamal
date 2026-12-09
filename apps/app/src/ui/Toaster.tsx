import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { followKeyboard } from './keyboard';
import type { Toasts } from './toasts';
import { toastSlots } from './ToastSlot';

/** How long a message stays. Longer when it offers an action, so there is time to take it. */
const STAY_MS = 4000;
const STAY_WITH_ACTION_MS = 8000;

/**
 * Shows the current toast. Rendered once, by the app's root, and drawn in the slot the screen
 * (or the sheet on top of it) offers, so a message never covers the navigation, a screen's
 * title or its main action (`ToastSlot.tsx`). A page with no slot (the sign-in, the device
 * check) shows it at the top.
 *
 * One message at a time: a new one takes the place of the one on screen, they never pile up.
 *
 * The two live regions are always in the page, empty, because a screen reader only announces
 * text that changes inside a region it already knows.
 */
export function Toaster({ toasts }: { toasts: Toasts }) {
  const toast = useSyncExternalStore(toasts.subscribe, toasts.getState);
  const slot = useSyncExternalStore(toastSlots.subscribe, toastSlots.getCurrent);
  const box = useRef<HTMLDivElement>(null);

  // A slot is near the bottom of the screen, where an on-screen keyboard comes up: while a
  // message is shown it is lifted by what the keyboard covers of the way down to its slot.
  const showing = toast !== null;
  useEffect(() => {
    const element = box.current;
    if (!showing || !element) return;
    return followKeyboard((covered) => {
      const anchor = element.parentElement?.getBoundingClientRect().bottom ?? window.innerHeight;
      const lift = Math.max(0, covered - (window.innerHeight - anchor));
      element.style.setProperty('--toast-lift', `${lift}px`);
    });
  }, [showing, slot]);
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

  const failed = toast?.tone === 'error';
  const regions = (
    <div className="toasts" ref={box}>
      <div role="status">{toast?.tone !== 'error' && body}</div>
      {/* Always listened to, and an "alert" only while it holds one: an empty alert inside
          a sheet would read as something wrong with the sheet. */}
      <div aria-live="assertive" aria-atomic="true" role={failed ? 'alert' : undefined}>
        {failed && body}
      </div>
    </div>
  );
  return slot === null ? regions : createPortal(regions, slot);
}
