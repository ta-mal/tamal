import { type RefObject, useEffect } from 'react';

/**
 * TM-1590: an explanation that lies over the screen (the offline chip's, on a phone) closes with a
 * tap anywhere outside it, or Escape, so it never keeps covering what a waiter needs. A tap on the
 * chip itself is left to the chip, which toggles it.
 */
export function useDismiss(
  open: boolean,
  close: () => void,
  inside: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      const root = inside.current;
      if (root !== null && event.target instanceof Node && root.contains(event.target)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close, inside]);
}
