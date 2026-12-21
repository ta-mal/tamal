import { useEffect, useId, useRef, useState } from 'react';
import { MAX_ORDER_NAME } from '../../../local/orderDocs';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';

const T = S.pos.orderScreen.name;

interface Props {
  /** The name now, or null when the order has none. */
  name: string | null;
  /** Saves the name (blank or null clears it); the sheet closes at once, the save follows. */
  onSave: (name: string | null) => void;
  onClose: () => void;
}

/**
 * #1246 (proposed, recommended default, D5): the optional name of an order with no table. One
 * text field with the keyboard up; Enter saves, or a tap on a quick name does. Never blocks
 * sending or paying: the order works the same with no name.
 */
export function NameSheet({ name, onSave, onClose }: Props) {
  const [text, setText] = useState(name ?? '');
  const formId = useId();
  const field = useRef<HTMLInputElement>(null);
  // The keyboard comes up with the sheet: one tap to open it, then typing. The dialog puts the
  // focus on its close button when it opens (a layout effect), so this runs after it.
  useEffect(() => {
    field.current?.focus();
  }, []);
  const done = (value: string | null) => {
    onSave(value);
    onClose();
  };
  return (
    <Sheet
      onClose={onClose}
      title={T.title}
      subtitle={T.subtitle}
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
          <label className="pos-label" htmlFor={`${formId}-name`}>
            {T.label}
          </label>
          <input
            id={`${formId}-name`}
            className="pos-input"
            type="text"
            value={text}
            maxLength={MAX_ORDER_NAME}
            placeholder={T.placeholder}
            autoComplete="off"
            enterKeyHint="done"
            ref={field}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </div>
        <div className="pos-group">
          <div className="pos-quick">
            {T.quick.map((each) => (
              <button
                key={each}
                type="button"
                className="pos-chip"
                onClick={() => {
                  done(each);
                }}
              >
                {each}
              </button>
            ))}
            {name !== null && (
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
      </form>
    </Sheet>
  );
}
