import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { type ReopenTrail, reopenTrailParts } from './reopenTrail';

interface ReopenBandProps {
  /** Paid and waiting for Cerrar de nuevo (no Cobrar on screen), or reopened to change. */
  closable: boolean;
  /** Who reopened it, who allowed it and why, or null when this tablet does not know yet. */
  trail: ReopenTrail | null;
  /** Cerrar de nuevo and its alert, when the check can be closed again. */
  children?: ReactNode;
}

/**
 * True when a line-clamped element hides a line. Firefox counts the letters' tails below the
 * last line as overflow (a pixel or two), so only more than half a line counts as cut.
 */
function hidesLines(el: HTMLElement | null): boolean {
  if (el === null) return false;
  const line = Number.parseFloat(getComputedStyle(el).lineHeight);
  return el.scrollHeight - el.clientHeight > (Number.isFinite(line) ? line / 2 : 6);
}

/**
 * The band of a reopened check (#727, #174). On a tablet its sentence and its trail show at most
 * two lines each (one each on a short tablet with Cobrar on screen), so the band never grows tall
 * enough to push Cobrar out of view (#960); when anything is cut, "Ver detalle" opens the whole
 * text in a sheet, which moves nothing on the ticket. On a phone both wrap whole and the button
 * never shows.
 */
export function ReopenBand({ closable, trail, children }: ReopenBandProps) {
  const note = closable ? S.pos.reopen.paidNote : S.pos.reopen.reopenedNote;
  const sentence = useRef<HTMLSpanElement>(null);
  const trailText = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  const parts = trail === null ? [] : reopenTrailParts(trail);
  const line = parts.join(' · ');

  useLayoutEffect(() => {
    const measure = () => {
      setCut(hidesLines(sentence.current) || hidesLines(trailText.current));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // A new width (the window, the button showing) can cut a line or free one.
    const watcher = new ResizeObserver(measure);
    for (const el of [sentence.current, trailText.current]) if (el !== null) watcher.observe(el);
    return () => {
      watcher.disconnect();
    };
  }, [note, line]);

  return (
    <>
      <div
        className={`pos-reopened pos-reopen-band${closable ? ' is-closable' : ''}`}
        role="status"
      >
        <span className="pos-reopen-text">
          <span ref={sentence}>{note}</span>
          {trail !== null && (
            <span ref={trailText} className="pos-reopen-trail" data-testid="reopen-trail">
              {line}
            </span>
          )}
        </span>
        {cut && (
          <button
            type="button"
            className="btn btn-outline btn-pos pos-reopen-more"
            onClick={() => {
              setOpen(true);
            }}
          >
            {S.pos.reopen.more}
          </button>
        )}
        {children}
      </div>
      {/* Outside the band: a live region would read the sheet's text out as news. */}
      {open && (
        <Sheet
          title={S.pos.reopen.detailTitle}
          onClose={() => {
            setOpen(false);
          }}
        >
          <p className="pos-reopen-detail-note">{note}</p>
          {parts.length > 0 && (
            <ul className="pos-reopen-detail" data-testid="reopen-detail">
              {parts.map((part, index) => (
                // The pieces have a fixed order and never move: the place is the key.
                <li key={index}>{part}</li>
              ))}
            </ul>
          )}
        </Sheet>
      )}
    </>
  );
}
