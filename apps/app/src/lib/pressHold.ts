import { useEffect, useState } from 'react';

/**
 * TM-1878: nothing a tap did not cause moves under a pointer that is pressed.
 *
 * A click is a press and a release. The order screen changes on its own a moment after a tap:
 * the save lands and the order is read again (a line added or taken off), and the "added" notice
 * comes when its save lands and goes 5 s later, taking or giving back a band above the lines. When
 * one of those lands between the press and the release, the release falls on whatever moved under
 * the pointer and the click is lost: "Dividir cuenta" opens nothing, a line is not selected. A
 * mouse at a PC till does it; so does every slow browser test (Firefox CI, `TAMAL_E2E_PRESS_MS`).
 *
 * While a pointer is pressed, those changes wait. The press ends with its click (the click is
 * aimed by then), when the browser takes the pointer over (a scroll), 300 ms after a release that
 * brings no click, or after `MAX_HOLD_MS` at most, so a finger left on the screen never freezes
 * it for long.
 */
export const MAX_HOLD_MS = 3_000;
/** A release with no click after it (a drag, a right button) ends the press this much later. */
export const NO_CLICK_MS = 300;

export interface PressHold {
  /** A pointer is pressed now. */
  pressed: () => boolean;
  /** Runs `run` now when nothing is pressed, else when the press ends. Returns its cancel. */
  after: (run: () => void) => () => void;
}

interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
}

const browserTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (id) => {
    clearTimeout(id as ReturnType<typeof setTimeout>);
  },
};

/** The hold over `target`'s pointer events (the window, in the app). */
export function createPressHold(target: EventTarget, timers: Timers = browserTimers): PressHold {
  let down = false;
  // The pointers pressed now (two fingers): the press ends when the last one is lifted.
  const pointers = new Set<number>();
  let timer: unknown = null;
  const waiting = new Set<() => void>();
  const stopTimer = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  const end = () => {
    stopTimer();
    pointers.clear();
    if (!down) return;
    down = false;
    const runs = [...waiting];
    waiting.clear();
    for (const run of runs) run();
  };
  const endIn = (ms: number) => {
    stopTimer();
    timer = timers.set(end, ms);
  };
  const idOf = (event: Event) => (event as Partial<PointerEvent>).pointerId ?? 0;
  // Capture on the target: seen before any handler of the page, even one that stops the event.
  const options = { capture: true, passive: true };
  target.addEventListener(
    'pointerdown',
    (event) => {
      pointers.add(idOf(event));
      // The longest hold counts from the first pointer of this press (it also replaces the
      // no-click wait of a release just before).
      if (pointers.size === 1) endIn(MAX_HOLD_MS);
      down = true;
    },
    options,
  );
  target.addEventListener(
    'pointerup',
    (event) => {
      pointers.delete(idOf(event));
      if (down && pointers.size === 0) endIn(NO_CLICK_MS);
    },
    options,
  );
  target.addEventListener(
    'pointercancel',
    (event) => {
      pointers.delete(idOf(event));
      if (pointers.size === 0) end();
    },
    options,
  );
  // The press's click is aimed when it is dispatched: what changes now lands after its handlers
  // ran. A click with no press behind it (Enter on a button, `element.click()`: `detail` 0) is not
  // the end of the press, nor is one while another finger is still down.
  target.addEventListener(
    'click',
    (event) => {
      if ((event as MouseEvent).detail > 0 && pointers.size === 0) end();
    },
    options,
  );
  // The window losing focus (another app) ends it; a field losing focus to the press does not
  // (a captured `blur` on the window is also every element's).
  target.addEventListener(
    'blur',
    (event) => {
      if (event.target === target) end();
    },
    options,
  );
  return {
    pressed: () => down,
    after: (run) => {
      if (!down) {
        run();
        return () => undefined;
      }
      // A function of its own: one `run` given twice waits twice.
      const once = () => {
        run();
      };
      waiting.add(once);
      return () => {
        waiting.delete(once);
      };
    },
  };
}

const NEVER_PRESSED: PressHold = {
  pressed: () => false,
  after: (run) => {
    run();
    return () => undefined;
  },
};

let shared: PressHold | null = null;

/** The app's one hold, over the window (none outside a browser: nothing is ever pressed). */
export function pressHold(): PressHold {
  if (typeof window === 'undefined') return NEVER_PRESSED;
  shared ??= createPressHold(window);
  return shared;
}

/**
 * `value`, except while a pointer is pressed: then the value shown when the press began, and the
 * new one once the press ends. A value that changes while nothing is pressed shows at once.
 */
export function useSteadyWhilePressed<T>(value: T, hold: PressHold = pressHold()): T {
  const [shown, setShown] = useState(value);
  const pressed = hold.pressed();
  // Kept in step during the render (React's "state from the last render"), so nothing lags.
  if (!pressed && !Object.is(shown, value)) setShown(value);
  useEffect(() => {
    if (Object.is(shown, value)) return undefined;
    return hold.after(() => {
      setShown(value);
    });
  }, [hold, shown, value]);
  return pressed ? shown : value;
}
