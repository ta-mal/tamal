import type { OrderLine } from '@tamal/api-client';
import { paper } from '@tamal/tickets';
import { useId, useState } from 'react';
import type { RemakeDishInput } from '../../../local/orderStore';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { messageOf } from '../useOrderActions';
import { NOTE_MAX, partsOf, toggleNote } from './noteParts';

interface Props {
  line: OrderLine;
  /** The same one-tap notes the note sheet offers. */
  quickNotes: readonly string[];
  /** Saves the remake; rejects with what the person is told. */
  onConfirm: (input: RemakeDishInput) => Promise<void>;
  onClose: () => void;
}

/** What "Enviar a cocina" hands over: no change at all is a note of null. */
export function remakeInput(note: string, reasonCode: string | null): RemakeDishInput {
  const text = note.trim();
  return { note: text === '' ? null : text, reasonCode };
}

/**
 * #1597 "Rehacer": a dish the kitchen already has goes out again, with what changes and, if the
 * waiter wants, why. Chip, then "Enviar a cocina": no PIN, no price change, a paid check stays
 * closed.
 */
export function RemakeSheet({ line, quickNotes, onConfirm, onClose }: Props) {
  const formId = useId();
  const [note, setNote] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    onConfirm(remakeInput(note, reason)).catch((failure: unknown) => {
      setError(messageOf(failure));
      setBusy(false);
    });
  };

  return (
    <Sheet
      onClose={onClose}
      title={S.pos.remake.title(line.name)}
      subtitle={S.pos.remake.helper}
      footer={
        <button
          type="submit"
          form={formId}
          className="btn btn-primary btn-pos pos-submit"
          aria-disabled={busy}
        >
          <span>{busy ? S.pos.remake.sending : S.pos.remake.send}</span>
        </button>
      }
    >
      <form
        id={formId}
        className="pos-item-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {error !== null && (
          <p className="pos-ticket-error" role="alert">
            {error}
          </p>
        )}
        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-note`}>
            <span>{S.pos.remake.change}</span>
            <em>{S.pos.item.optional}</em>
          </label>
          <div className="pos-quick">
            {quickNotes.map((quick) => (
              <button
                key={quick}
                type="button"
                className="pos-chip"
                aria-pressed={partsOf(note).includes(quick)}
                onClick={() => {
                  setNote((before) => toggleNote(before, quick));
                }}
              >
                {quick}
              </button>
            ))}
          </div>
          <input
            id={`${formId}-note`}
            className="pos-input"
            type="text"
            value={note}
            maxLength={NOTE_MAX}
            placeholder={S.pos.item.notePlaceholder}
            autoComplete="off"
            enterKeyHint="done"
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </div>
        <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-why`}>
          <span className="pos-label" id={`${formId}-why`}>
            {S.pos.remake.reason}
          </span>
          <div className="pos-quick">
            {Object.entries(paper.kitchen.remakeReasons).map(([code, label]) => (
              <button
                key={code}
                type="button"
                role="radio"
                aria-checked={reason === code}
                className="pos-chip"
                onClick={() => {
                  setReason((before) => (before === code ? null : code));
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </form>
    </Sheet>
  );
}
