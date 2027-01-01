import { useState } from 'react';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { moreGuests } from './GuestChips';

const T = S.pos.orderScreen.guestsSheet;

/** A number from 1 to 6, or a clear, ends the question; "+" goes on from 7, one tap each. */
export function closesOnChoice(next: number | null): boolean {
  return next === null || next <= 6;
}

/**
 * The count the chips show and "+" counts from: the last tap made in this sheet while there is
 * one (the order may not be read back with it yet), else what the order has.
 */
export function countShown(last: number | null | undefined, guests: number | null): number | null {
  return last === undefined ? guests : last;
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
export function GuestsSheet({ guests: read, onChoose, onClose }: Props) {
  const [last, setLast] = useState<number | null | undefined>(undefined);
  const guests = countShown(last, read);
  const big = guests !== null && guests > 6;
  const choose = (next: number | null) => {
    setLast(next);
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
