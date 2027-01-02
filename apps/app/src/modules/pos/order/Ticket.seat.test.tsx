import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder, sendLines } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitBySeat } from '../../../local/splitDocs';
import { ticketRows } from './lines';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { Ticket } from './Ticket';

/**
 * TM-2295 (proposed, recommended default, blind loop r159): every line, sent or not, has a seat
 * row "Asiento 1 · 2 · 3 · 4 · +" (shown on the selected one): its seat lit, a tap moves it.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

/** A gringa on seat 1 and a taco on seat 2, sent; an agua on seat 1 not sent yet. */
function seated(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0159', table: { id: id(459), label: '9' } },
    ana(),
  );
  const sent = addLine(
    addLine(empty, { item: GRINGA, seat: 1 }, ana(1)),
    { item: PASTOR, seat: 2 },
    ana(2),
  );
  const kitchen = sendLines(
    sent,
    (sent.lines ?? []).map((l) => l.id),
    null,
    ana(3),
  );
  return addLine(kitchen, { item: AGUA, seat: 1 }, ana(4));
}

const seatsOf = (order: Order) => ({
  guests: null,
  used: (order.lines ?? []).flatMap((l) => (l.seat == null ? [] : [l.seat])),
});

const html = (order: Order, onMoveSeat?: (line: OrderLine, seat: number) => void) =>
  renderToStaticMarkup(
    <Ticket
      order={order}
      rows={ticketRows(order)}
      error={null}
      onDismissError={() => undefined}
      sending={false}
      sendNote={null}
      onSend={() => undefined}
      onVoid={() => undefined}
      voided={[]}
      names={{}}
      reasons={{}}
      discountReasons={{}}
      onDiscount={() => undefined}
      onRemoveDiscount={() => undefined}
      onStep={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
      {...(onMoveSeat === undefined ? {} : { onMoveSeat, seats: seatsOf(order) })}
    />,
  );

const rowsOf = (markup: string) =>
  [...markup.matchAll(/data-testid="line-seat-row"(.*?)<\/div>/g)].map((m) => m[1] ?? '');
const chips = (row: string) =>
  [...row.matchAll(/aria-pressed="(true|false)"[^>]*data-seat="(\d+)"/g)].map(
    (m) => `${m[2] ?? ''}${m[1] === 'true' ? '*' : ''}`,
  );

describe('a seat row on every line, sent or not (TM-2295)', () => {
  it('shows the seats of the strip and "+", with the seat of the dish lit', () => {
    const rows = rowsOf(html(seated(), () => undefined));
    expect(rows).toHaveLength(3); // both sent dishes and the one not sent
    expect(rows.map(chips)).toEqual([
      ['1*', '2', '3', '4', '5'],
      ['1', '2*', '3', '4', '5'],
      ['1*', '2', '3', '4', '5'],
    ]);
    expect(rows[1]).toContain(`aria-label="Mover al asiento 3: ${PASTOR.name}"`);
    // Never read as "Pasar a Cuenta 2" (#1737), which moves a dish between checks.
    expect(rows.join('')).not.toContain('aria-label="Pasar a');
    expect(rows[1]).toContain(`aria-label="Otro asiento: ${PASTOR.name}"`);
  });

  it('has no row without a handler (seats off or nobody can sell)', () => {
    expect(html(seated())).not.toContain('line-seat-row');
  });

  it('a dish on a check with a cobro says it stays; a seat whose check has one is dim', () => {
    const order = splitBySeat(seated(), ana(10));
    const [one] = [...order.checks].sort((a, b) => a.seq - b.seq);
    const paid = addPayment(
      order,
      { checkId: one?.id ?? '', method: 'cash', amount: 100, tip: 0, tendered: 100 },
      ana(11),
      SHIFT,
    );
    const rows = rowsOf(html(paid, () => undefined));
    expect(rows[0]).toContain('Cobrado: se queda en su asiento');
    expect(rows[0]).not.toContain('data-seat');
    // The taco on seat 2: seat 1's check has a cobro (dim); seat 3 has no check once a cobro exists.
    expect(rows[1]).toMatch(
      /class="pos-chip is-dim" aria-pressed="false" aria-label="Mover al asiento 1/,
    );
    expect(rows[1]).toMatch(
      /class="pos-chip is-dim" aria-pressed="false" aria-label="Mover al asiento 3/,
    );
  });
});
