import type { Order } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { heldOrders, pickupClock } from '../../../local/pickupView';
import { onServerClock } from '../../../local/serverClock';
import { S } from '../../../strings';
import { PickupSheet } from './PickupSheet';
import '../orderName.css';

const T = S.pos.orderScreen.pickup;

/** The time, in minutes from now, a preset chip stands for, as the tablet's own clock reads it. */
export function presetPickup(minutes: number, tabletNowMs: number): string {
  return new Date(tabletNowMs + minutes * 60_000).toISOString();
}

interface Props {
  /** The pickup time now (ISO, tablet clock), or null for "Ahora". */
  pickupAt: string | null;
  /** The order, once it exists: its server reading and whether its dishes are held. */
  order: Order | null;
  timeZone: string | null;
  /** Saves a choice (null: "Ahora"). One tap for a preset. */
  onChoose: (pickupAt: string | null) => void;
  /** "Mandar ya": the held dishes go to the kitchen now; left out: the person cannot sell. */
  onFire?: (() => void) | undefined;
}

/**
 * #1649 "¿Para cuándo?": under the order bar of a take-out. "Ahora" is the default and needs no
 * tap; "15 min", "30 min" and "45 min" are one tap each; "Otra hora" opens a time field. With a
 * time set the last chip reads "Recoge 13:40". A take-out sent for later also offers "Mandar ya".
 */
export function PickupBar({ pickupAt, order, timeZone, onChoose, onFire }: Props) {
  const [choosing, setChoosing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 20_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  // The server's reading only while it is of this very choice (a new choice clears it).
  const due = order?.pickup_at === pickupAt ? (order.pickup_due_at ?? null) : null;
  const clock =
    pickupAt === null ? null : pickupClock({ pickup_at: pickupAt, pickup_due_at: due }, timeZone);
  const held = order !== null && heldOrders([order], onServerClock(now)).length > 0;
  return (
    <div className="pos-pickup-bar" role="group" aria-label={T.group} data-testid="pickup-bar">
      <button
        type="button"
        className="pos-chip"
        aria-pressed={pickupAt === null}
        onClick={() => {
          onChoose(null);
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
            onChoose(presetPickup(minutes, Date.now()));
          }}
        >
          {T.preset(minutes)}
        </button>
      ))}
      <button
        type="button"
        className="pos-chip"
        aria-pressed={clock !== null}
        onClick={() => {
          setChoosing(true);
        }}
      >
        {clock === null ? T.other : T.at(clock)}
      </button>
      {held && onFire !== undefined && (
        <button type="button" className="btn btn-primary pos-pickup-fire" onClick={onFire}>
          {T.fireNow}
        </button>
      )}
      {choosing && (
        <PickupSheet
          timeZone={timeZone}
          initial={pickupAt === null ? '' : (clockInput(pickupAt, timeZone) ?? '')}
          onSave={onChoose}
          onClose={() => {
            setChoosing(false);
          }}
        />
      )}
    </div>
  );
}

/** "13:40" as a time field wants it. */
function clockInput(pickupAt: string, timeZone: string | null): string | null {
  return pickupClock({ pickup_at: pickupAt, pickup_due_at: null }, timeZone);
}
