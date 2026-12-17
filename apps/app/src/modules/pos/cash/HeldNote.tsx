import { S } from '../../../strings';

/** Tells the cashier the shift they just closed is held for a manager (#175). */
export function HeldNote({ held }: { held: boolean }) {
  if (!held) return null;
  return (
    <p className="cash-note" role="status" data-testid="cash-held">
      {S.pos.cash.closedHeld}
    </p>
  );
}
