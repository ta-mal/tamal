import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { moreGuests } from './GuestChips';

const T = S.pos.orderScreen.guestsSheet;

/** A number from 1 to 6, or a clear, ends the question; "+" goes on from 7, one tap each. */
export function closesOnChoice(next: number | null): boolean {
  return next === null || next <= 6;
}

interface Props {
  /** The count now, or null when none was set. */
  guests: number | null;
  /** The count tapped, or null when the chosen chip was tapped again. */
  onChoose: (guests: number | null) => void;
  onClose: () => void;
}

/**
 * TM-2172 (proposed, recommended default, waiter loop r135): the "¿Cuántas personas?" chips as a
 * sheet, for a table that has already been sent to the kitchen (the chips are folded into the
 * title then). One tap on a number saves it and closes the sheet (2 taps with the title's).
 */
export function GuestsSheet({ guests, onChoose, onClose }: Props) {
  const big = guests !== null && guests > 6;
  const choose = (next: number | null) => {
    onChoose(next);
    if (closesOnChoice(next)) onClose();
  };
  return (
    <Sheet
      onClose={onClose}
      title={T.title}
      subtitle={S.pos.orderScreen.guestsAsk}
      footer={
        <button type="button" className="btn btn-primary btn-pos pos-submit" onClick={onClose}>
          <span>{T.done}</span>
        </button>
      }
    >
      <div className="pos-group">
        <div className="pos-quick" role="group" aria-label={S.pos.orderScreen.guestsAsk}>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <button
              key={n}
              type="button"
              className="pos-chip"
              aria-pressed={guests === n}
              aria-label={S.pos.orderScreen.guestsChip(n)}
              onClick={() => {
                choose(guests === n ? null : n);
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
              choose(moreGuests(guests));
            }}
          >
            {big ? `${String(guests)}+` : '+'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
