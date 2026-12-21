import { MONEY_LIMITS } from '@tamal/money';
import { S } from '../../../strings';
import { seatChoices } from './lines';

/** The seats on the strip: one per guest said, any seat in use or chosen, and four at least when
 * nobody said how many people sit there (the design's "Mesa · 1 · 2 · 3 · 4"). */
export function stripSeats(of: {
  guests: number | null;
  used: readonly number[];
  current: number | null;
}): number[] {
  const top = Math.max(...seatChoices(of), of.guests === null ? 4 : 1);
  return Array.from({ length: top }, (_, n) => n + 1);
}

/** The seat after the last one on the strip: what "+" chooses. Null when there is no room left. */
export function nextSeat(of: {
  guests: number | null;
  used: readonly number[];
  current: number | null;
}): number | null {
  const next = Math.max(...stripSeats(of)) + 1;
  return next > MONEY_LIMITS.maxCount ? null : next;
}

/**
 * #1201 (design 08 section 5.2): "Mesa · 1 · 2 · 3 · 4" above the order's lines, only when the
 * location turned seats on. One tap picks the seat every dish added after it goes to; "Mesa" is no
 * seat. Ignoring the strip is fine: it never blocks the order.
 */
export function SeatStrip({
  guests,
  used,
  current,
  onChoose,
}: {
  guests: number | null;
  used: readonly number[];
  current: number | null;
  onChoose: (seat: number | null) => void;
}) {
  const more = nextSeat({ guests, used, current });
  return (
    <div className="pos-seat-strip" role="group" aria-label={S.pos.item.seatStripLabel}>
      <span className="pos-seat-ask" aria-hidden="true">
        {S.pos.item.seatStripLabel}
      </span>
      <div className="pos-seat-row">
        <button
          type="button"
          className="pos-chip"
          aria-pressed={current === null}
          aria-label={S.pos.item.seatStripTableSpoken}
          onClick={() => {
            onChoose(null);
          }}
        >
          {S.pos.item.seatStripTable}
        </button>
        {stripSeats({ guests, used, current }).map((n) => (
          <button
            key={n}
            type="button"
            className="pos-chip"
            aria-pressed={current === n}
            aria-label={S.pos.item.seatSpoken(n)}
            onClick={() => {
              onChoose(n);
            }}
          >
            {n}
          </button>
        ))}
        {more !== null && (
          <button
            type="button"
            className="pos-chip"
            aria-label={S.pos.item.moreSeats}
            onClick={() => {
              onChoose(more);
            }}
          >
            +
          </button>
        )}
      </div>
    </div>
  );
}
