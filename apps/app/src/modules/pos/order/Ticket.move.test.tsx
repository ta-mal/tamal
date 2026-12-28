import type { Order, OrderLine, Payment } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { splitByItem } from '../../../local/splitDocs';
import { ticketRows } from './lines';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { Ticket } from './Ticket';

/**
 * #1737 (proposed, recommended default, waiter loop r34): after a split by dish each line names
 * its check, and the selected line offers "Pasar a Cuenta 2" (a tap on the line, a tap on it).
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function byDish(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0005', table: { id: id(405), label: '5' } },
    ana(),
  );
  const order = addLine(
    addLine(empty, { item: PASTOR, seat: 1 }, ana(1)),
    { item: GRINGA, seat: 6 },
    ana(2),
  );
  const [first, second] = order.lines ?? [];
  const split = splitByItem(
    order,
    2,
    new Map([
      [first?.id ?? '', 1],
      [second?.id ?? '', 2],
    ]),
    ana(3),
  );
  // A third dish, for seat 2, on Cuenta 2 (the current check).
  return addLine(
    split,
    { item: PASTOR, seat: 2, checkId: split.checks.find((c) => c.seq === 2)?.id ?? null },
    ana(4),
  );
}

const html = (order: Order, onMove?: (line: OrderLine, checkId: string) => void) =>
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
      {...(onMove === undefined ? {} : { onMove })}
    />,
  );

describe('each line names its check and moves with "Pasar a" (#1737)', () => {
  it('tags every line with its check', () => {
    const markup = html(byDish(), () => undefined);
    const tags = [...markup.matchAll(/data-testid="line-check">([^<]*)</g)].map((m) => m[1]);
    expect(tags).toEqual(['Cuenta 1', 'Cuenta 2', 'Cuenta 2']);
  });

  it('offers the other check on each line: "Pasar a Cuenta 1" on the newest', () => {
    const markup = html(byDish(), () => undefined);
    const moves = [...markup.matchAll(/data-testid="line-move"[^>]*>([^<]*)</g)].map((m) => m[1]);
    // Every line has its own row of moves; the screen shows only the selected line's.
    expect(moves).toEqual(['Pasar a Cuenta 2', 'Pasar a Cuenta 1', 'Pasar a Cuenta 1']);
  });

  it('has no tag and no move without a split by dish, or without a handler', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0006', table: { id: id(406), label: '6' } },
      ana(),
    );
    expect(html(addLine(empty, { item: PASTOR }, ana(1)), () => undefined)).not.toContain(
      'line-check',
    );
    expect(html(byDish())).not.toContain('line-move');
  });

  it('never offers a check with a payment standing, and each move names its dish', () => {
    const order = byDish();
    const one = order.checks.find((c) => c.seq === 1);
    const paid = {
      ...order,
      payments: [{ id: id(950), check_id: one?.id ?? '', amount: 2500, reversal: null } as Payment],
    };
    const markup = html(paid, () => undefined);
    const moves = [...markup.matchAll(/data-testid="line-move"[^>]*>([^<]*)</g)].map((m) => m[1]);
    // Cuenta 1 has a cobro: no "Pasar a Cuenta 1"; its own dish still offers Cuenta 2, and a tap
    // there says why it stays (`move_line_paid`).
    expect(moves).toEqual(['Pasar a Cuenta 2']);
    expect(markup).toContain(`aria-label="Pasar a Cuenta 2: ${PASTOR.name}"`);
  });
});
