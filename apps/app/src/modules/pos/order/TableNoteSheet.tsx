import { useId, useState } from 'react';
import { hasChip, toggleTableNote } from '../../../local/tableNote';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';

const T = S.pos.orderScreen.tableNote;
/** The longest note typed here; the contract takes more (a join adds two tables' notes). */
export const TABLE_NOTE_TYPED_MAX = 120;

interface Props {
  /** The note now, or null when the table has none. */
  note: string | null;
  /** Saves the note (blank or null clears it); the sheet closes at once, the save follows. */
  onSave: (note: string | null) => void;
  onClose: () => void;
  /** TM-2156: the order already went to the kitchen: no printed comanda follows this note. */
  sent?: boolean;
}

/**
 * #1883 "Nota de mesa" (proposed, recommended default, waiter loop r62): a note the whole floor
 * and the kitchen see. A quick chip saves at once and closes the sheet (2 taps with the bar's
 * chip): it is added after what the note has, or taken off when it is already there (shown
 * pressed). The text field is the slow path, "Guardar" saves what it says. Never required.
 */
export function TableNoteSheet({ note, onSave, onClose, sent = false }: Props) {
  const [text, setText] = useState(note ?? '');
  const formId = useId();
  const done = (value: string | null) => {
    onSave(value);
    onClose();
  };
  return (
    <Sheet
      onClose={onClose}
      title={T.title}
      subtitle={sent ? T.subtitleSent : T.subtitle}
      footer={
        <button type="submit" form={formId} className="btn btn-primary btn-pos pos-submit">
          <span>{T.save}</span>
        </button>
      }
    >
      <form
        id={formId}
        className="pos-item-form"
        onSubmit={(event) => {
          event.preventDefault();
          done(text.trim() === '' ? null : text);
        }}
      >
        <div className="pos-group">
          <div className="pos-quick">
            {T.quick.map((each) => (
              <button
                key={each}
                type="button"
                className="pos-chip"
                aria-pressed={hasChip(note, each)}
                onClick={() => {
                  done(toggleTableNote(note, each));
                }}
              >
                {each}
              </button>
            ))}
            {note !== null && (
              <button
                type="button"
                className="pos-chip"
                onClick={() => {
                  done(null);
                }}
              >
                {T.clear}
              </button>
            )}
          </div>
        </div>
        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-note`}>
            {T.label}
          </label>
          <input
            id={`${formId}-note`}
            className="pos-input"
            type="text"
            value={text}
            maxLength={Math.max(TABLE_NOTE_TYPED_MAX, note?.length ?? 0)}
            placeholder={T.placeholder}
            autoComplete="off"
            enterKeyHint="done"
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </div>
      </form>
    </Sheet>
  );
}
