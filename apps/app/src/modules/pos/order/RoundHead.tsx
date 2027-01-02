import { S } from '../../../strings';

/** TM-2272: one station's ticket of the round, to copy from its header's menu. */
export interface RoundCopy {
  stationId: string;
  stationName: string;
  sentEventId: string;
}

/**
 * The header of a sent round (design 08 section 5.2, #1241): "Repetir" for that round, and how
 * many dishes it holds, so two sends of one minute are told apart (#1261). An order with a single
 * round spends no row of the ticket on it; with two or more, each has its header, the latest too,
 * so the dishes under a header are exactly the ones its button brings back. #1621: after a join,
 * where the round came from ("de Mesa 2", or "compartida" for what was asked for after it).
 * TM-2272 (design 5.8): a ⋯ menu with "Reimprimir comanda" for that round's ticket, one row per
 * station when the round went to two.
 */
export function RoundHead({
  time,
  origin = null,
  who = null,
  count,
  onRepeat,
  copies = [],
  onReprint,
  busy = false,
}: {
  time: string;
  origin?: string | null;
  /** TM-1935: the first names of who rang it ("Ana", "Ana y Beto"); null when none is known. */
  who?: string | null;
  count: number;
  onRepeat: () => void;
  copies?: readonly RoundCopy[];
  onReprint?: (copy: RoundCopy) => void;
  busy?: boolean;
}) {
  return (
    <li className="pos-round" data-testid="round-head">
      <span>
        {S.pos.ticket.roundOf(time)}
        {who !== null && <span data-testid="round-who"> · {who}</span>}
        {origin !== null && <span data-testid="round-origin"> · {origin}</span>} ·{' '}
        {S.pos.ticket.pieces(count)}
      </span>
      <span className="pos-round-actions">
        {onReprint !== undefined && copies.length > 0 && (
          <details className="pos-round-menu">
            <summary
              className="btn btn-outline pos-round-more"
              data-testid="round-menu"
              aria-label={S.pos.ticket.roundMoreSpoken(time)}
            >
              ⋯
            </summary>
            <span className="pos-round-menu-list">
              {copies.map((copy) => (
                <button
                  key={copy.sentEventId}
                  type="button"
                  className="btn btn-outline pos-round-reprint"
                  data-testid="round-reprint"
                  disabled={busy}
                  onClick={(event) => {
                    // Close the menu: the copy is on its way.
                    event.currentTarget.closest('details')?.removeAttribute('open');
                    onReprint(copy);
                  }}
                >
                  {copies.length > 1
                    ? S.pos.ticket.reprintStation(copy.stationName)
                    : S.pos.ticket.reprint}
                </button>
              ))}
            </span>
          </details>
        )}
        <button
          type="button"
          className="btn btn-outline pos-round-repeat"
          aria-label={S.pos.ticket.roundSpoken(time, count)}
          onClick={onRepeat}
        >
          {S.pos.ticket.repeatButton}
        </button>
      </span>
    </li>
  );
}
