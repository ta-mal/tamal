import { S } from '../../../strings';

/**
 * The header of a sent round (design 08 section 5.2, #1241): "Repetir" for that round, and how
 * many dishes it holds, so two sends of one minute are told apart (#1261). An order with a single
 * round spends no row of the ticket on it; with two or more, each has its header, the latest too,
 * so the dishes under a header are exactly the ones its button brings back. #1621: after a join,
 * where the round came from ("de Mesa 2", or "compartida" for what was asked for after it).
 */
export function RoundHead({
  time,
  origin = null,
  who = null,
  count,
  onRepeat,
}: {
  time: string;
  origin?: string | null;
  /** TM-1935: the first names of who rang it ("Ana", "Ana y Beto"); null when none is known. */
  who?: string | null;
  count: number;
  onRepeat: () => void;
}) {
  return (
    <li className="pos-round" data-testid="round-head">
      <span>
        {S.pos.ticket.roundOf(time)}
        {who !== null && <span data-testid="round-who"> · {who}</span>}
        {origin !== null && <span data-testid="round-origin"> · {origin}</span>} ·{' '}
        {S.pos.ticket.pieces(count)}
      </span>
      <button
        type="button"
        className="btn btn-outline pos-round-repeat"
        aria-label={S.pos.ticket.roundSpoken(time, count)}
        onClick={onRepeat}
      >
        {S.pos.ticket.repeatButton}
      </button>
    </li>
  );
}
