import { useEffect, useId, useState } from 'react';
import type { Location } from '@tamal/api-client';
import { S } from '../../strings';
import type { Mark } from './menuForm';

interface Props {
  locations: readonly Location[];
  /** The marks read so far, by location ('' when the account sees none). */
  marks: Readonly<Record<string, Mark>>;
  /** Reads the dish as a location sees it, into `marks`. */
  onRead: (locationId: string) => Promise<void>;
  onChange: (locationId: string, available: boolean) => void;
  disabled: boolean;
}

/**
 * "Agotado" (#158): what the dish will be at a location once the panel is saved. With more than
 * one location the person picks which.
 */
export function SoldOut({ locations, marks, onRead, onChange, disabled }: Props) {
  const id = useId();
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const mark = marks[locationId];
  const [failed, setFailed] = useState(false);
  const missing = mark === undefined;

  useEffect(() => {
    if (!missing) return undefined;
    const run = { stopped: false };
    setFailed(false);
    onRead(locationId).catch(() => {
      if (!run.stopped) setFailed(true);
    });
    return () => {
      run.stopped = true;
    };
    // `onRead` is made on every render: only another location, or a mark dropped, reads again.
  }, [locationId, missing]);

  const available = mark?.available !== false;
  return (
    <section className="dish-soldout" aria-label={S.menu.soldOutTitle}>
      {locations.length > 1 && (
        <div className="field">
          <label htmlFor={`${id}-loc`}>{S.menu.soldOutLocation}</label>
          <select
            id={`${id}-loc`}
            value={locationId}
            disabled={disabled}
            onChange={(e) => {
              setLocationId(e.target.value);
            }}
          >
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="dish-soldout-row">
        <b role="status" data-out={!available}>
          {missing ? '' : available ? S.menu.onSale : S.menu.soldOut}
        </b>
        <button
          type="button"
          className="btn btn-outline"
          disabled={disabled || missing}
          onClick={() => {
            onChange(locationId, !available);
          }}
        >
          {available ? S.menu.markSoldOut : S.menu.backOnSale}
        </button>
      </div>
      {failed && (
        <p className="notice notice-error" role="alert">
          {S.menu.soldOutReadError}
        </p>
      )}
    </section>
  );
}
