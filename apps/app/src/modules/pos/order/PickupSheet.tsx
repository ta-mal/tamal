import { useEffect, useId, useRef, useState } from 'react';
import { wallTimeToMs } from '../../../local/pickupView';
import { onServerClock, toTabletClock } from '../../../local/serverClock';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';

const T = S.pos.orderScreen.pickup;

interface Props {
  /** The location's time zone (the hour the cashier reads is on its clock); null: the tablet's. */
  timeZone: string | null;
  /** The time now, "13:40" (what the field starts with), or empty. */
  initial: string;
  /** Saves the chosen time (ISO, on this tablet's clock); the sheet closes after. */
  onSave: (pickupAt: string) => void;
  onClose: () => void;
}

/**
 * #1649 "Otra hora": one time field for today. The hour the cashier reads is the real time (the
 * server's clock), so it is put back on the tablet's own clock before it is saved. A time that
 * has passed is refused with a short note and the sheet stays.
 */
export function PickupSheet({ timeZone, initial, onSave, onClose }: Props) {
  const [text, setText] = useState(initial);
  const [note, setNote] = useState<string | null>(null);
  const formId = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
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
          const serverNow = onServerClock(Date.now());
          const chosen = wallTimeToMs(text, serverNow, timeZone);
          if (chosen === null) {
            setNote(S.pos.errors.bad_pickup);
            return;
          }
          if (chosen <= serverNow) {
            setNote(T.past);
            return;
          }
          onSave(new Date(toTabletClock(chosen)).toISOString());
          onClose();
        }}
      >
        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-time`}>
            {T.label}
          </label>
          <input
            id={`${formId}-time`}
            className="pos-input"
            type="time"
            value={text}
            required
            ref={field}
            onChange={(event) => {
              setText(event.target.value);
              setNote(null);
            }}
          />
          <small role="alert" className="pos-name-left" data-testid="pickup-note">
            {note ?? ''}
          </small>
        </div>
      </form>
    </Sheet>
  );
}
