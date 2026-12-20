import { type MouseEvent, type PointerEvent, useCallback, useRef } from 'react';

/** How long a finger stays on a tile before it counts as a long press (design 3). */
export const LONG_PRESS_MS = 500;

/** How far the finger may drift (px) before it is a scroll, not a press. */
const DRIFT = 10;

/**
 * A long press on a button, as props to spread on it. The press fires `onLongPress` once; the
 * click that follows the release is swallowed, so a long press never also opens the order.
 * `contextmenu` (a right click, or Android's own long press) does the same at once.
 */
export function useLongPress(onLongPress: () => void) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);

  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  }, []);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      cancel();
      fired.current = false;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => {
        timer.current = null;
        fired.current = true;
        onLongPress();
      }, LONG_PRESS_MS);
    },
    [cancel, onLongPress],
  );

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const from = start.current;
      if (from === null) return;
      if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > DRIFT) cancel();
    },
    [cancel],
  );

  // The click of a long press comes right after the release; a later keyboard click is a new one.
  const onPointerUp = useCallback(() => {
    cancel();
    if (fired.current) {
      window.setTimeout(() => {
        fired.current = false;
      }, 80);
    }
  }, [cancel]);

  const onContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      cancel();
      fired.current = true;
      onLongPress();
    },
    [cancel, onLongPress],
  );

  /** Wrap the tile's own click: it runs only when the press was short. */
  const guard = useCallback((click: () => void) => {
    if (fired.current) {
      fired.current = false;
      return;
    }
    click();
  }, []);

  return {
    props: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onContextMenu,
    },
    guard,
  };
}
