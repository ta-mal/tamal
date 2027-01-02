import type { KitchenLineView } from '../../../local/kitchenDocs';
import { type SeatPart, tapLines } from './cocinaGroups';
import { K } from './kitchenStrings';

const WHOLE = /^\d+$/;

/** "Asiento 3", or "Mesa" for the dishes with no seat. */
function seatName(seat: number | null): string {
  return seat === null ? K.tableSeat : K.seat(seat);
}

/** "3" on a seat's button, or "Mesa". */
function seatNumber(seat: number | null): string {
  return seat === null ? K.tableSeat : String(seat);
}

/**
 * What a dish row says: quantity, name, its marks, options, allergy, note and seat. #2004: a
 * whole count reads "9 × Gringa"; a row of several seats shows them under it (`seats`, as text
 * when the dish cannot be marked; `hideSeat` leaves out the one-seat line).
 */
export function LineBody({
  line,
  qty,
  done,
  seats = null,
  hideSeat = false,
  offMenu = false,
}: {
  line: KitchenLineView;
  qty: string;
  done: boolean;
  seats?: readonly SeatPart[] | null;
  hideSeat?: boolean;
  /** #1930: a dish the menu does not have. */
  offMenu?: boolean;
}) {
  return (
    <>
      <span className="cocina-dish">
        {done && (
          <span className="cocina-check-mark" aria-hidden="true">
            ✓
          </span>
        )}
        <b>{qty}</b>
        {WHOLE.test(qty) ? ' × ' : ' '}
        {line.voided || line.replaced || done ? <s>{line.name}</s> : line.name}
        {done && <span className="cocina-dish-undo">{K.undo}</span>}
      </span>
      {offMenu && (
        <span className="cocina-mod" data-testid="cocina-off-menu">
          {K.offMenu}
        </span>
      )}
      {line.voided && <span className="cocina-void">{K.doNotMake}</span>}
      {line.replaced && !line.voided && (
        <span className="cocina-replaced" data-testid="cocina-replaced">
          {K.replacedTag}
        </span>
      )}
      {line.change !== null && !line.voided && (
        <span className="cocina-change" data-testid="cocina-change">
          {K.lineChange(line.change)}
        </span>
      )}
      {line.soldOut && !done && (
        <span className="cocina-void" data-testid="cocina-sold-out">
          {K.soldOut}
        </span>
      )}
      {line.modifiers.map((modifier) => (
        <span key={modifier} className="cocina-mod">
          + {modifier}
        </span>
      ))}
      {line.allergy !== null && !line.voided && (
        <span className="cocina-allergy" data-testid="cocina-allergy">
          {K.allergy(line.allergy)}
        </span>
      )}
      {line.note !== null && <span className="cocina-note">{line.note}</span>}
      {!hideSeat && line.seat !== null && <span className="cocina-seat">{K.seat(line.seat)}</span>}
      {seats !== null && (
        <span className="cocina-seat">
          {K.seats} {seats.map((part) => seatNumber(part.seat)).join(', ')}
        </span>
      )}
    </>
  );
}

/**
 * #2004 (proposed, recommended default "cocina-agrupa"): the seats of a row of the same dish, in
 * order, each a small button that marks (or takes back) that seat's plates alone, as the dish
 * itself did before the row grouped them. The row's own tap still marks every plate at once.
 */
export function SeatButtons({
  seats,
  name,
  title,
  doneOf,
  busy,
  onDish,
}: {
  seats: readonly SeatPart[];
  name: string;
  title: string;
  doneOf: (line: KitchenLineView) => boolean;
  /** Any plate of the row still saving: no seat is tapped meanwhile, so none is written twice. */
  busy: boolean;
  onDish: (lines: KitchenLineView[]) => void;
}) {
  return (
    <div className="cocina-seats" role="group" aria-label={`${K.seats}: ${name}`}>
      <span className="cocina-seats-label" aria-hidden="true">
        {K.seats}
      </span>
      {seats.map((part) => {
        const done = part.lines.every(doneOf);
        const seat = seatName(part.seat);
        const tap = tapLines(part.lines, doneOf);
        const dish = `${String(tap.reduce((sum, l) => sum + l.plates, 0))} ${name}`;
        return (
          <button
            key={part.seat ?? 'mesa'}
            type="button"
            className="cocina-seat-tap"
            data-testid="cocina-seat"
            aria-pressed={done}
            disabled={busy}
            aria-busy={busy}
            aria-label={done ? K.seatUndoFor(seat, dish, title) : K.seatDoneFor(seat, dish, title)}
            onClick={() => {
              onDish(tap);
            }}
          >
            {done && (
              <span className="cocina-seat-check" aria-hidden="true">
                ✓
              </span>
            )}
            {seatNumber(part.seat)}
          </button>
        );
      })}
    </div>
  );
}
