import type { Order } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { heldOrders, pickupClock } from '../../../local/pickupView';
import { onServerClock } from '../../../local/serverClock';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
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
  /** Saves a choice (null: "Ahora"). One tap for a preset once the sheet is open. */
  onChoose: (pickupAt: string | null) => void;
  /** "Mandar ya": the held dishes go to the kitchen now; left out: the person cannot sell. */
  onFire?: (() => void) | undefined;
  /** TM-1346: the order is still being read; the chip is in its place but cannot be pressed. */
  pending?: boolean;
}

/**
 * #1649 "¿Para cuándo?": one chip in the order's bar of a take-out, so the menu keeps its rows.
 * It reads "Ahora" (the default: no tap) or "Recoge 13:40"; a tap opens the sheet with Ahora,
 * 15, 30 and 45 min (one tap each), a time field, and "Mandar ya" for dishes held from Cocina.
 */
export function PickupBar({ pickupAt, order, timeZone, onChoose, onFire, pending = false }: Props) {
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
  // While its dishes are held from Cocina the chip says so: "Mandar ya" is in its sheet.
  const said = clock === null ? T.now : held ? `${T.at(clock)} · ${T.heldChip}` : T.at(clock);
  return (
    <>
      <button
        type="button"
        className={`pos-pickup-chip${clock === null ? '' : ' is-set'}${held ? ' is-held' : ''}`}
        data-testid="pickup-bar"
        aria-haspopup="dialog"
        aria-label={`${T.group} ${said}`}
        title={T.group}
        disabled={pending}
        onClick={() => {
          setChoosing(true);
        }}
      >
        <Icon name="clock" />
        {clock === null ? (
          <span>{T.now}</span>
        ) : (
          // On a phone the word "Recoge" goes (the clock icon says it) and the hour stays.
          // Held: "13:40 · Programado" (one row of buttons on a 1024 px tablet); a phone keeps the
          // word "Programado" (never the colour alone) and leaves the hour to the sheet and the
          // chip's spoken name, which says it all ("Recoge 13:40 · Programado").
          <span>
            {!held && <span className="pos-pickup-word">{T.atWord} </span>}
            <span className="pos-pickup-hour">{clock}</span>
            {held && (
              <span className="pos-pickup-held-word">
                <span className="pos-pickup-word"> · </span>
                {T.heldChip}
              </span>
            )}
          </span>
        )}
      </button>
      {choosing && (
        <PickupSheet
          timeZone={timeZone}
          pickupAt={pickupAt}
          initial={pickupAt === null ? '' : (clockInput(pickupAt, timeZone) ?? '')}
          heldFor={held ? clock : null}
          onChoose={onChoose}
          onPreset={(minutes) => {
            onChoose(presetPickup(minutes, Date.now()));
          }}
          onFire={held ? onFire : undefined}
          onClose={() => {
            setChoosing(false);
          }}
        />
      )}
    </>
  );
}

/** "13:40" as a time field wants it. */
function clockInput(pickupAt: string, timeZone: string | null): string | null {
  return pickupClock({ pickup_at: pickupAt, pickup_due_at: null }, timeZone);
}
