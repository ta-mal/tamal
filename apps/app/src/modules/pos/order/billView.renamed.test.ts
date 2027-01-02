import type { Centavos, Order, OrderLine } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder, sendLines } from '../../../local/orderDocs';
import { billView } from './billView';

/**
 * #2135 (waiter loop r125): the owner renamed a dish while a table had it. The Cuenta on screen
 * shows one dish of one price as one row, under the newest name a line of it took (the menu's
 * now), never the same plate under two names.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset: number): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const RENAMED = { ...GRINGA, name: 'Gringa de pastor con queso', short_name: 'GRINGA QUESO' };

function sent(order: Order, at: number): Order {
  const ids = (order.lines ?? []).filter((l) => l.sent_at == null).map((l) => l.id);
  return sendLines(order, ids, null, ana(at));
}

describe('a renamed dish is one row of the Cuenta (#2135)', () => {
  it('two rounds before and two after the rename read "4 Gringa de pastor con queso"', () => {
    let order = openOrder(
      { location: LOCATION, folio: 'A-0001', table: { id: id(402), label: '2' } },
      ana(0),
    );
    order = sent(addLine(order, { item: GRINGA }, ana(1)), 2);
    order = sent(addLine(order, { item: GRINGA }, ana(3)), 4);
    order = sent(addLine(order, { item: RENAMED }, ana(5)), 6);
    order = sent(addLine(order, { item: RENAMED }, ana(7)), 8);
    order = computeOrder(order);

    const rows = billView(order, undefined, []).rows;

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Gringa de pastor con queso', qty: '4' });
    expect(rows[0]?.gross).toBe(4 * GRINGA.price);
    // The kitchen's lines keep the names they were sent with.
    const names = (order.lines ?? []).map((l: OrderLine) => l.name);
    expect(names.filter((n) => n === GRINGA.name)).toHaveLength(2);
  });

  it('another price of the same dish stays a row of its own', () => {
    let order = openOrder(
      { location: LOCATION, folio: 'A-0002', table: { id: id(403), label: '3' } },
      ana(0),
    );
    order = sent(addLine(order, { item: GRINGA }, ana(1)), 2);
    order = sent(
      addLine(order, { item: { ...RENAMED, price: (GRINGA.price + 1000) as Centavos } }, ana(3)),
      4,
    );
    const rows = billView(computeOrder(order), undefined, []).rows;
    expect(rows.map((r) => r.name)).toEqual([GRINGA.name, RENAMED.name]);
  });

  it('two dishes not on the menu at one price stay two rows, each under its own name (#1930)', () => {
    const FUERA = {
      ...GRINGA,
      id: id(290),
      name: 'Fuera de menú',
      short_name: 'Fuera',
      open_price: true,
      off_menu: true,
    };
    let order = openOrder(
      { location: LOCATION, folio: 'A-0003', table: { id: id(404), label: '4' } },
      ana(0),
    );
    order = sent(addLine(order, { item: FUERA, name: 'Pastel', unitPrice: 15000 }, ana(1)), 2);
    order = sent(addLine(order, { item: FUERA, name: 'Vino', unitPrice: 15000 }, ana(3)), 4);

    const rows = billView(computeOrder(order), undefined, [], undefined, new Set([FUERA.id])).rows;

    expect(rows.map((r) => [r.name, r.qty, r.gross])).toEqual([
      ['Pastel', '1', 15000],
      ['Vino', '1', 15000],
    ]);
  });
});
