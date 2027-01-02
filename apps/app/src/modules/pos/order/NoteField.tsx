import { useEffect, useRef, useState } from 'react';
import { S } from '../../../strings';
import { countShown, moveOverflow, typeNote } from './noteParts';

/** TM-2271: what a dish note can move to: the table's note, and how to save it. */
export interface TableNoteLink {
  note: string | null;
  /** Resolves true once the note is saved (or held for the order's first dish); false if not. */
  save: (next: string | null) => Promise<boolean>;
}

/** The id of the "Nota llena" button, so "Agregar" can take the waiter to it. */
export const spillId = (id: string) => `${id}-spill`;

/**
 * Closing a sheet whose note still waits to be moved: the first close (X, backdrop, Escape) takes
 * the waiter to the "Nota llena" button instead, so the text is not thrown away unseen; a second
 * close is a choice to leave it.
 */
export function useCloseGuard(held: boolean, id: string, onClose: () => void): () => void {
  const warned = useRef(false);
  // Once the text moved, the next text that waits is warned about again.
  useEffect(() => {
    if (!held) warned.current = false;
  }, [held]);
  return () => {
    if (held && !warned.current) {
      warned.current = true;
      document.getElementById(spillId(id))?.focus();
      return;
    }
    onClose();
  };
}

/**
 * TM-2271 "nota-contador" (ERMO's choice): the text field of a dish note. A counter ("72/80")
 * shows from 60 characters. Typing never stops silently: what goes past 80 (typed or pasted)
 * waits in `spill`, and "Nota llena · sigue en nota de mesa" moves it, with one tap, after what
 * the table note already says. With no table note to take it (a take-out) the field says how
 * many characters were left out.
 */
export function NoteField({
  id,
  note,
  onNote,
  spill,
  onSpill,
  link,
}: {
  id: string;
  note: string;
  onNote: (next: string) => void;
  spill: string;
  onSpill: (next: string) => void;
  link: TableNoteLink | null;
}) {
  const [moved, setMoved] = useState(false);
  const [refused, setRefused] = useState(false);
  const count = countShown(note);
  const T = S.pos.item;
  const pending = spill.trim() !== '';
  const move = async () => {
    if (link === null) return;
    const next = moveOverflow(link.note, spill);
    if (next === null) {
      setRefused(true);
      return;
    }
    // The text leaves the field only once the table note took it.
    if (await link.save(next)) {
      onSpill('');
      setRefused(false);
      setMoved(true);
    } else {
      setRefused(true);
    }
  };
  return (
    <>
      <input
        id={id}
        className="pos-input"
        type="text"
        value={note}
        placeholder={T.notePlaceholder}
        autoComplete="off"
        enterKeyHint="done"
        aria-describedby={`${id}-count`}
        onChange={(event) => {
          const value = event.target.value;
          const typed = typeNote(value, spill, event.target.selectionStart === value.length);
          onNote(typed.note);
          onSpill(typed.spill);
          setMoved(false);
          setRefused(false);
        }}
      />
      <div className="pos-note-status" id={`${id}-count`}>
        {count !== null && (
          <span className={note.length >= 80 ? 'pos-note-count is-full' : 'pos-note-count'}>
            {count}
          </span>
        )}
        {pending && link !== null && (
          <button
            type="button"
            id={spillId(id)}
            className="pos-note-full"
            onClick={() => void move()}
          >
            {T.noteFull}
          </button>
        )}
        {pending && link === null && (
          <span role="status">{T.noteDropped(spill.trim().length)}</span>
        )}
        {moved && !pending && <span role="status">{T.noteMoved}</span>}
        {refused && <span role="alert">{T.noteTableFull}</span>}
      </div>
    </>
  );
}
