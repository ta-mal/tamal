import { S } from '../../../strings';

/** The count a "+" tap gives: one more than now, from 7, never past the 99 a table can hold. */
export function moreGuests(now: number | null): number {
  return Math.min(99, Math.max(7, (now ?? 0) + 1));
}

/**
 * "¿Cuántas personas?" (design 5.1, ERMO 2026-12-19, #1134): optional, one tap, no keyboard.
 * Chips 1 to 6 and "+" (one more, from 7). A tap on the chosen one clears it. Ignoring the row is
 * fine: it never blocks the order.
 */
export function GuestChips({
  guests,
  onChoose,
}: {
  guests: number | null;
  /** The count tapped, or null when the chosen chip was tapped again. */
  onChoose: (guests: number | null) => void;
}) {
  const big = guests !== null && guests > 6;
  return (
    <div
      className="pos-guest-chips"
      role="group"
      aria-label={S.pos.orderScreen.guestsAsk}
      // A phone's bar drops the row once a number is chosen; the order's sheet still has it (#1219).
      data-chosen={guests === null ? undefined : ''}
    >
      <span className="pos-guest-ask">{S.pos.orderScreen.guestsAsk}</span>
      <div className="pos-guest-row">
        {[1, 2, 3, 4, 5, 6].map((n) => (
          <button
            key={n}
            type="button"
            className="pos-chip"
            aria-pressed={guests === n}
            aria-label={S.pos.orderScreen.guestsChip(n)}
            onClick={() => {
              onChoose(guests === n ? null : n);
            }}
          >
            {n}
          </button>
        ))}
        <button
          type="button"
          className="pos-chip"
          aria-pressed={big}
          aria-label={S.pos.orderScreen.guestsMore}
          onClick={() => {
            onChoose(moreGuests(guests));
          }}
        >
          {big ? `${String(guests)}+` : '+'}
        </button>
      </div>
    </div>
  );
}
