import { CLOCK_ES, clockNoteTitle } from '../pin/clockNote';

/**
 * #1798 (proposed, recommended default "seguir-vendiendo"; design 9 "Tablet clock wrong at the
 * PIN"): under the greeting on every screen while the PIN session waits on the tablet's clock for
 * its token. It says how far off the clock is, where to fix it and that selling goes on. Nothing
 * to tap: it goes away by itself once the clock is right.
 */
export function ClockNote({ offsetMs }: { offsetMs: number | null }) {
  if (offsetMs === null) return null;
  return (
    <p className="notice clock-note" role="status" data-testid="clock-note">
      <strong>{clockNoteTitle(offsetMs)}</strong> {CLOCK_ES.body}
    </p>
  );
}
