import { useEffect, useId, useRef, useState } from 'react';
import {
  appNumberMax,
  appNumberText,
  appOrderName,
  deliveryAppOf,
} from '../../../local/deliveryApps';
import { MAX_ORDER_NAME } from '../../../local/orderDocs';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';

const T = S.pos.orderScreen.name;
/** From this many letters the field says how many are left. */
const NEAR = 30;

interface Props {
  /** The name now, or null when the order has none. */
  name: string | null;
  /** Saves the name (blank or null clears it); the sheet closes at once, the save follows. */
  onSave: (name: string | null) => void;
  onClose: () => void;
  /** #1888: the delivery apps offered as chips (`appsFor` the order's channel); none: no chips. */
  apps?: readonly string[];
}

/** #1888: the app a name already says, and what follows it (the app's order number). */
function startOf(
  name: string | null,
  apps: readonly string[],
): { app: string | null; rest: string } {
  const app = deliveryAppOf(name);
  if (name === null || app === null || !apps.includes(app)) return { app: null, rest: '' };
  const spaced = name.normalize('NFKC').trim().replace(/\s+/g, ' ');
  return { app, rest: appNumberText(app, spaced.slice(app.length).trim()) };
}

/**
 * #1246 (proposed, recommended default, D5): the optional name of an order with no table. One
 * text field with the keyboard up; Enter saves, or a tap on a quick name does. Never blocks
 * sending or paying: the order works the same with no name.
 * #1888 (proposed, waiter loop r64): a delivery app's chip picks the app and puts its order
 * number field in place of the name, keyboard up: "Rappi", 4821, Guardar names it "Rappi 4821"
 * (2 taps with no number). Cobrar then opens on the app (`pay/appPay.ts`).
 */
export function NameSheet({ name, onSave, onClose, apps = [] }: Props) {
  const [text, setText] = useState(name ?? '');
  const start = startOf(name, apps);
  const [app, setApp] = useState<string | null>(start.app);
  const [number, setNumber] = useState(start.rest);
  const formId = useId();
  const field = useRef<HTMLInputElement>(null);
  const numberField = useRef<HTMLInputElement>(null);
  // The keyboard comes up with the sheet: one tap to open it, then typing. The dialog puts the
  // focus on its close button when it opens (a layout effect), so this runs after it. #1888: on
  // the app's number field once an app is picked.
  useEffect(() => {
    (app === null ? field : numberField).current?.focus();
  }, [app]);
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
          if (app !== null) done(appOrderName(app, number));
          else done(text.trim() === '' ? null : text);
        }}
      >
        {app !== null && (
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${formId}-app-number`}>
              {T.appNumber(app)}
            </label>
            <input
              id={`${formId}-app-number`}
              className="pos-input"
              type="text"
              value={number}
              maxLength={appNumberMax(app)}
              placeholder={T.appNumberPlaceholder}
              autoComplete="off"
              enterKeyHint="done"
              ref={numberField}
              onChange={(event) => {
                // only what the app's payment reference keeps, so it carries the number
                setNumber(appNumberText(app, event.target.value));
              }}
            />
          </div>
        )}
        {app === null && (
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
              aria-describedby={`${formId}-left`}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
            {/* #1325: the field stops at the limit; near it, say how many letters are left, so a
              name is never cut without the waiter seeing it. */}
            <small
              id={`${formId}-left`}
              className="pos-name-left"
              role="status"
              data-testid="name-left"
            >
              {text.length >= NEAR ? T.left(MAX_ORDER_NAME - text.length) : ''}
            </small>
          </div>
        )}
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
          {apps.length > 0 && (
            <div className="pos-quick" role="group" aria-label={T.apps}>
              {apps.map((each) => (
                <button
                  key={each}
                  type="button"
                  className="pos-chip"
                  aria-pressed={app === each}
                  onClick={() => {
                    // A second tap on the picked app goes back to a name of her own.
                    setApp((before) => (before === each ? null : each));
                  }}
                >
                  {each}
                </button>
              ))}
            </div>
          )}
        </div>
      </form>
    </Sheet>
  );
}
