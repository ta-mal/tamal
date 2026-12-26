import { useId, useState } from 'react';
import { wallTimeToMs } from '../../../local/pickupView';
import { onServerClock, toTabletClock } from '../../../local/serverClock';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderName.css';
import '../orderSheet.css';

const T = S.pos.orderScreen.pickup;

interface Props {
  /** The location's time zone (the hour the cashier reads is on its clock); null: the tablet's. */
  timeZone: string | null;
  /** The pickup time now (ISO, tablet clock), or null for "Ahora": which chip is lit. */
  pickupAt: string | null;
  /** The time now, "13:40" (what the field starts with), or empty. */
  initial: string;
  /** The pickup hour of dishes held from Cocina now ("13:40"), or null: nothing is held. */
  heldFor: string | null;
  /** Saves a choice (null: "Ahora"; a time: ISO, on this tablet's clock). */
  onChoose: (pickupAt: string | null) => void;
  /** A preset, in minutes from now. */
  onPreset: (minutes: number) => void;
  /** "Mandar ya" for held dishes; left out: no button. */
  onFire?: (() => void) | undefined;
  onClose: () => void;
}

/**
 * #1649 "¿Para cuándo?": the chips Ahora, 15, 30 and 45 min (the tap that chooses closes the
 * sheet) and "Otra hora", one time field for today. The hour the cashier reads is the real time
 * (the server's clock), so it is put back on the tablet's own clock before it is saved. A time
 * that has passed is refused with a short note and the sheet stays. Held dishes get "Mandar ya".
 */
export function PickupSheet({
  timeZone,
  pickupAt,
  initial,
  heldFor,
  onChoose,
  onPreset,
  onFire,
  onClose,
}: Props) {
  const [text, setText] = useState(initial);
  const [note, setNote] = useState<string | null>(null);
  const formId = useId();
  return (
    <Sheet
      onClose={onClose}
      title={T.group}
      subtitle={T.subtitle}
      footer={
        <button type="submit" form={formId} className="btn btn-outline btn-pos pos-submit">
          <span>{T.save}</span>
        </button>
      }
    >
      {heldFor !== null && onFire !== undefined && (
        <div className="pos-pickup-held" role="status">
          <span>{T.heldNoFire(heldFor)}</span>
          <button
            type="button"
            className="btn btn-primary btn-pos"
            onClick={() => {
              onFire();
              onClose();
            }}
          >
            {T.fireNow}
          </button>
        </div>
      )}
      <div className="pos-pickup-presets" role="group" aria-label={T.group}>
        <button
          type="button"
          className="pos-chip"
          aria-pressed={pickupAt === null}
          onClick={() => {
            onChoose(null);
            onClose();
          }}
        >
          {T.now}
        </button>
        {T.presets.map((minutes) => (
          <button
            key={minutes}
            type="button"
            className="pos-chip"
            aria-pressed={false}
            onClick={() => {
              onPreset(minutes);
              onClose();
            }}
          >
            {T.preset(minutes)}
          </button>
        ))}
      </div>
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
          onChoose(new Date(toTabletClock(chosen)).toISOString());
          onClose();
        }}
      >
        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-time`}>
            {T.other}
          </label>
          <input
            id={`${formId}-time`}
            className="pos-input"
            type="time"
            value={text}
            required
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
