import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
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
  /** What closing asks, when what would be lost is not (only) what was typed. */
  ask?: { title: string; text: string; leave: string };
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
  ask: words = { title: S.panel.leaveTitle, text: S.panel.leaveText, leave: S.panel.leave },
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
  };
  const ask = () => {
    before.current = focused.current ?? ref.current;
    setAsking(true);
  };
  const close = () => {
    if (busy) return;
    if (asking) stay();
    else if (dirty) ask();
    else onClose();
  };
  useBackAnswer(close, SHEET);

  // After "Seguir aquí", once the footer is back: what had the focus may be in it.
  useLayoutEffect(() => {
    const to = before.current;
    if (asking || to === null) return;
    before.current = null;
    to.focus();
    // it is gone or disabled: the panel itself, never the page
    if (document.activeElement !== to) ref.current?.focus();
  }, [asking]);

  // The focus falls to <body> when the button that had it is disabled (saving) or taken away (a
  // photo removed), and an Escape there never passes through the <dialog>.
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const dialog = ref.current;
      if (event.key !== 'Escape' || event.defaultPrevented || dialog === null) return;
      if (event.target instanceof Node && dialog.contains(event.target)) return; // its onKeyDown
      if ([...document.querySelectorAll('dialog[open]')].at(-1) !== dialog) return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return undefined;
    // one opened again before the last one was out
    document.querySelectorAll('.slide-panel-out').forEach((each) => {
      each.remove();
    });
    // only now: turning "reduce motion" off, or opening it again below, brings no second entrance
    if (!reducedMotion()) dialog.dataset.arriving = '';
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
      tabIndex={-1}
      aria-labelledby={titleId}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) delete event.currentTarget.dataset.arriving;
      }}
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
        // another window opened from inside it: that one answers
        if ((event.target as Element).closest('dialog') !== event.currentTarget) return;
        // the page's own keys (a keypad) wait for the answer
        if (asking) event.stopPropagation();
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
        const dialog = event.currentTarget;
        if (event.target !== dialog || dialog.open || !dialog.isConnected) return;
        // The browser may still close it by force (Android's Back twice). Nothing is lost for it.
        if (busy || dirty) {
          const was = focused.current;
          dialog.showModal(); // puts the focus on its first button
          focused.current = was;
          if (!busy && !asking) ask();
        } else onClose(); // the caller must know, or it could not open it again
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
        {footer !== undefined && (
          <footer className="slide-panel-foot" hidden={asking}>
            {footer}
          </footer>
        )}
        {asking && (
          <footer className="slide-panel-foot" role="group" aria-label={words.title}>
            <p role="alert">
              <b>{words.title}</b> {words.text}
            </p>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                stay(); // the caller may keep it open, to say something first
                onClose();
              }}
            >
              {words.leave}
            </button>
            <button type="button" autoFocus className="btn btn-primary" onClick={stay}>
              {S.panel.stay}
            </button>
          </footer>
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
