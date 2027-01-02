import { K } from './kitchenStrings';

interface StationChipProps {
  name: string;
  pressed: boolean;
  /** TM-2156: a ticket of this station has a table note the cook has not seen. */
  freshNote: boolean;
  onPick: () => void;
}

/** A station's chip on the Cocina bar; a dot says a ticket there has a "Nota nueva". */
export function StationChip({ name, pressed, freshNote, onPick }: StationChipProps) {
  return (
    <button
      type="button"
      className="cocina-station"
      aria-pressed={pressed}
      aria-label={freshNote ? K.stationFreshNote(name) : undefined}
      onClick={onPick}
    >
      {name}
      {freshNote && <span className="cocina-station-dot" data-testid="cocina-station-dot" />}
    </button>
  );
}
