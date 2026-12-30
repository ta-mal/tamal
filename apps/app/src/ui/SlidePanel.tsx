import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { SHEET, useBackAnswer } from '../shell/backGesture';
import { S } from '../strings';
import { Icon } from './Icon';
import { pictureOf, reducedMotion } from './leaving';

interface SlidePanelProps {
  title: string;
  /** The person closed it (Cerrar, Escape, a tap outside, the system Back): stop rendering it. */
  onClose: () => void;
  /** Something is typed and not saved: closing asks first. */
  dirty?: boolean;
  /** It is saving: it cannot be closed. */
  busy?: boolean;
  /** Pinned under the scrolling body: the button that finishes what the panel asks for. */
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * A panel over the page: it comes in from the right, and on a phone from below. Rendering it
 * opens it, and it slides out by itself when it is no longer rendered (after a save too), so the
 * caller keeps no "closing" state. The browser's own `<dialog>`, as `Sheet`: the page behind
 * cannot be reached, and the focus goes back to what opened it without moving the page.
 */
export function SlidePanel({
  title,
  onClose,
  dirty = false,
  busy = false,
  footer,
  children,
}: SlidePanelProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [asking, setAsking] = useState(false);
  /** The last thing focused in the panel: a tap outside takes the focus away. */
  const focused = useRef<HTMLElement | null>(null);
  /** Where the person was when the question came up. */
  const before = useRef<HTMLElement | null>(null);
  /** The press began outside too: selecting text and letting go outside does not close it. */
  const pressedOutside = useRef(false);

  const stay = () => {
    setAsking(false);
    before.current?.focus();
  };
  const close = () => {
    if (busy) return;
    if (asking) stay();
    else if (dirty) {
      before.current = focused.current;
      setAsking(true);
    } else onClose();
  };
  useBackAnswer(close, SHEET);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return undefined;
    // one opened again before the last one was out
    document.querySelectorAll('.slide-panel-out').forEach((each) => {
      each.remove();
    });
    if (!dialog.open) dialog.showModal();
    return () => {
      if (!reducedMotion()) slideOut(dialog);
      dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="slide-panel"
      aria-labelledby={titleId}
      onFocus={(event) => {
        // a press outside focuses the <dialog> itself
        if (event.target !== event.currentTarget) focused.current = event.target;
      }}
      onPointerDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressedOutside.current) close();
      }}
      onKeyDown={(event) => {
        // A second Escape in a row closes a <dialog> without asking the page: never let it.
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return; // a file picker inside it
        event.preventDefault();
        close();
      }}
      onClose={(event) => {
        // the browser may still close it by force: the caller must know, or it could not reopen
        if (event.target === event.currentTarget && !event.currentTarget.open) onClose();
      }}
    >
      <div className="slide-panel-box">
        <header className="slide-panel-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="btn btn-ghost" onClick={close}>
            <Icon name="close" />
            {S.panel.close}
          </button>
        </header>
        <div className="slide-panel-body">{children}</div>
        {asking ? (
          <footer className="slide-panel-foot" role="group" aria-label={S.panel.leaveTitle}>
            <p role="alert">
              <b>{S.panel.leaveTitle}</b> {S.panel.leaveText}
            </p>
            <button type="button" className="btn btn-outline" onClick={onClose}>
              {S.panel.leave}
            </button>
            <button type="button" autoFocus className="btn btn-primary" onClick={stay}>
              {S.panel.stay}
            </button>
          </footer>
        ) : (
          footer !== undefined && <footer className="slide-panel-foot">{footer}</footer>
        )}
      </div>
    </dialog>
  );
}

function slideOut(dialog: HTMLDialogElement): void {
  const out = document.createElement('div');
  out.className = 'slide-panel-out';
  const picture = pictureOf(dialog);
  // closed while still coming in: it leaves from where it is
  picture.style.setProperty('--slide-from', getComputedStyle(dialog).transform);
  out.append(picture);
  document.body.append(out);
  void Promise.allSettled(picture.getAnimations().map((each) => each.finished)).then(() => {
    out.remove();
  });
}
