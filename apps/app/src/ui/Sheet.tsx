import { type MouseEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { es } from '../strings';
import { IconButton } from './Button';
import { ToastSlot } from './ToastSlot';

/**
 * How much of the bottom of the page the on-screen keyboard covers, in CSS pixels: what the
 * layout is tall, less what is still visible. A few pixels of difference are a browser bar
 * moving, not a keyboard.
 */
export function keyboardInset(
  layoutHeight: number,
  visibleHeight: number,
  offsetTop: number,
  scale = 1,
) {
  // Zoomed in with two fingers, less of the page is visible too: that is not a keyboard.
  if (scale > 1.01) return 0;
  const covered = Math.round(layoutHeight - visibleHeight - offsetTop);
  return covered > 60 ? covered : 0;
}

interface SheetProps {
  open: boolean;
  /** Asked by the close button, the Escape key, the system's back gesture and a tap outside. */
  onClose: () => void;
  title: string;
  subtitle?: string;
  /** Buttons pinned under the content. */
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * The app's one modal surface. The same component is a sheet that rises from the bottom on a
 * phone and a dialog in the middle from a tablet up: the stylesheet decides from the width of
 * the app, so a screen never chooses.
 *
 * It is the browser's own `<dialog>`: the page behind cannot be reached or read while it is
 * open, focus moves in and goes back to where it was on close, and Escape closes it.
 */
export function Sheet({ open, onClose, title, subtitle, footer, children }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // The <dialog> element stays in the page, closed, and only its content comes and goes:
  // the browser hands focus back to what opened a dialog only if it is closed while still
  // in the page. A layout effect, so it opens before anything is painted.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    return () => {
      dialog?.close();
    };
  }, []);

  // The on-screen keyboard covers the bottom of the page without making the page shorter (iOS
  // always, Android in a browser). While the sheet is open it is told how much is covered, so
  // it stays above the keyboard and the field being typed in is never under it.
  useEffect(() => {
    const dialog = ref.current;
    const viewport = window.visualViewport;
    if (!open || !dialog || !viewport) return;
    const follow = () => {
      const covered = keyboardInset(
        window.innerHeight,
        viewport.height,
        viewport.offsetTop,
        viewport.scale,
      );
      dialog.style.setProperty('--keyboard-inset', `${covered}px`);
      const field = document.activeElement;
      if (covered > 0 && field instanceof HTMLElement && dialog.contains(field)) {
        field.scrollIntoView({ block: 'nearest' });
      }
    };
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
      dialog.style.removeProperty('--keyboard-inset');
    };
  }, [open]);

  // The dialog element is the dimmed area; its content is the box inside. A tap that lands on
  // the dialog itself landed outside the box.
  const closeIfOutside = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={open ? titleId : undefined}
      onClick={closeIfOutside}
      // Escape and the back gesture: the owner updates its state, and the effect closes it.
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {open && (
        <div className={footer === undefined ? 'sheet-box' : 'sheet-box has-foot'}>
          <header className="sheet-head">
            <h2 id={titleId}>
              {title}
              {subtitle !== undefined && <small>{subtitle}</small>}
            </h2>
            <IconButton icon="x" label={es.common.close} onClick={onClose} />
          </header>
          <div className="sheet-body">{children}</div>
          {/* What is said about something done in the sheet is said in the sheet. */}
          <ToastSlot of="sheet" />
          {footer !== undefined && <footer className="sheet-foot">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
