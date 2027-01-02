import type { Order, OrderLine } from '@tamal/api-client';
import { seatMoveOf } from '../../../local/seatMove';
import { S } from '../../../strings';
import { nextSeat, stripSeats } from './SeatStrip';

/** TM-2295: a dish to another seat (`useOrderActions().moveSeat`). */
export type SeatMoveHandler = (line: OrderLine, seat: number) => void;

/** The seats the order's strip shows: its guests and the seats its dishes use. */
export interface SeatsOfOrder {
  guests: number | null;
  used: readonly number[];
}

/**
 * TM-2295 (design 08 section 5.2): "Asiento  1 · 2 · 3 · +" under a selected line, sent or not.
 * Its seat is lit; a tap on another moves the dish there at once (with the tap that selects the
 * line, 2 taps): no PIN, nothing for the kitchen. A dish on a check with a cobro says so instead,
 * and a seat whose check has one is dimmed (the tap says why, `S.pos.errors.seat_move_*`).
 */
export function SeatRow({
  order,
  line,
  seats,
  onMoveSeat,
}: {
  order: Order | null;
  line: OrderLine;
  seats: SeatsOfOrder;
  onMoveSeat: SeatMoveHandler;
}) {
  const current = line.seat ?? null;
  const shown = stripSeats({ ...seats, current });
  const more = nextSeat({ ...seats, current });
  const refusalAt = (seat: number) =>
    order === null ? null : seatMoveOf(order, line.id, seat).refused;
  const other = shown.find((n) => n !== current) ?? more;
  if (other !== null && refusalAt(other) === 'line_paid') {
    return (
      <div className="pos-tline-seat" data-testid="line-seat-row">
        <span className="pos-tline-seat-paid">{S.pos.ticket.seatRowPaid}</span>
      </div>
    );
  }
  const chip = (seat: number, label: string, spoken: string) => {
    const mine = seat === current;
    const refused = mine ? null : refusalAt(seat);
    const dim = refused === 'check_paid' || refused === 'no_check';
    return (
      <button
        key={seat}
        type="button"
        className={`pos-chip${dim ? ' is-dim' : ''}`}
        aria-pressed={mine}
        aria-label={mine ? S.pos.item.seatSpoken(seat) : `${spoken}: ${line.name}`}
        data-testid="line-seat"
        data-seat={seat}
        onClick={() => {
          if (!mine) onMoveSeat(line, seat);
        }}
      >
        {label}
      </button>
    );
  };
  return (
    <div
      className="pos-tline-seat"
      role="group"
      aria-label={`${S.pos.ticket.seatRowLabel}: ${line.name}`}
      data-testid="line-seat-row"
    >
      <span className="pos-tline-seat-ask" aria-hidden="true">
        {S.pos.ticket.seatRowLabel}
      </span>
      {shown.map((n) => chip(n, String(n), S.pos.ticket.seatRowMove(n)))}
      {more !== null && chip(more, '+', S.pos.ticket.seatRowNew)}
    </div>
  );
}
