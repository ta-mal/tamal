import type { OrderLine } from '@tamal/api-client';
import { S } from '../../../strings';

interface Props {
  line: OrderLine;
  /** "Cambiar": the menu opens for the dish that replaces it. Left out: no button. */
  onSwap?: ((line: OrderLine) => void) | undefined;
  /** "Quitar": the void, by its own rules. Left out: no button. */
  onDrop?: ((line: OrderLine) => void) | undefined;
}

/**
 * #1903 (proposed, recommended default "avisar-meseros", waiter loop r68): under a sent dish
 * that ran out before the kitchen finished it, "Agotado: ofrece otra cosa" with one tap to
 * replace it or to take it off. A person the screen gives no handler reads the words alone.
 */
export function SoldOutSentRow({ line, onSwap: swapHandler, onDrop }: Props) {
  // A dish several checks share (#1618) has no one check for the new dish: only "Quitar"; the
  // waiter adds the new dish and shares it as any other.
  const onSwap = (line.share_check_ids ?? []).length > 0 ? undefined : swapHandler;
  return (
    <div className="pos-tline-out is-sent-out" data-testid="sold-out-sent">
      <span className="pos-sent-out-words">{S.pos.ticket.soldOutSent}</span>
      {(onSwap !== undefined || onDrop !== undefined) && (
        <span className="pos-sent-out-actions">
          {onSwap !== undefined && (
            <button
              type="button"
              className="btn btn-outline pos-swap"
              data-testid="swap-sent"
              aria-label={S.pos.ticket.swapSpoken(line.name)}
              onClick={() => {
                onSwap(line);
              }}
            >
              {S.pos.ticket.swap}
            </button>
          )}
          {onDrop !== undefined && (
            <button
              type="button"
              className="btn btn-outline pos-swap"
              data-testid="drop-sent"
              aria-label={S.pos.ticket.dropSentSpoken(line.name)}
              onClick={() => {
                onDrop(line);
              }}
            >
              {S.pos.ticket.dropSent}
            </button>
          )}
        </span>
      )}
    </div>
  );
}
