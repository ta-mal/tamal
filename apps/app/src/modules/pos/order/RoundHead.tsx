import { S } from '../../../strings';

/**
 * The header of an older sent round (design 08 section 5.2, #1241): "Repetir" for that round.
 * The latest round has its button in the ticket's head instead, so a table with one round (the
 * usual one) spends no row of the ticket on it.
 */
export function RoundHead({ time, onRepeat }: { time: string; onRepeat: () => void }) {
  return (
    <li className="pos-round" data-testid="round-head">
      <span>{S.pos.ticket.roundOf(time)}</span>
      <button
        type="button"
        className="btn btn-outline pos-round-repeat"
        aria-label={S.pos.ticket.repeatSpoken(time)}
        onClick={onRepeat}
      >
        {S.pos.ticket.repeatButton}
      </button>
    </li>
  );
}
