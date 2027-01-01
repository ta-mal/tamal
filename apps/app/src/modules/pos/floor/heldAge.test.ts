import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { heldAgeOf, heldSendTargets } from './heldAge';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';

/**
 * TM-2169 (proposed, recommended default (waiter loop r133)): a main held "En espera" says how long
 * the rest of its order has been out ("1 en espera · 12 min"), turns amber once every sent dish is
 * Listo (or served), and then a chip sends the held dishes in one tap.
 */
const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const BAR = id(701);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const COOK = id(310);
const options = { stations: STATIONS, kitchen: new Map([[COOK, true]]) };
const line = (n: number) => id(900 + n);
let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8800 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data,
  }) as unknown as OrderEvent;

/** A starter sent at minute 5, a main held (qty 2). */
function orderOf(events: OrderEvent[], extra: OrderLine[] = []): Order {
  const lines = [
    lineOf(1, 'Quesadilla', 6500, { sent_at: at(5) }),
    lineOf(3, 'Huarache', 12000, { qty: '2' as unknown as OrderLine['qty'], held: true }),
    ...extra,
  ];
  return { ...openOrderOf(1, { lines }), events };
}
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1)] });
const ready = ev('kitchen_ready', 9, { station_id: KITCHEN, line_ids: [line(1)] });
const served = ev('served', 10, { line_ids: [line(1)] });
const now = (minutes: number) => T0_MS + minutes * MINUTE;

describe('the age of a held dish (TM-2169)', () => {
  it('counts from when the rest of the order was sent, not from the hold', () => {
    expect(heldAgeOf(orderOf([sent]), now(17), options)).toMatchObject({ minutes: 12 });
  });

  it('keeps counting from the first send when more was sent later', () => {
    const later = lineOf(4, 'Agua', 3000, { sent_at: at(14) });
    expect(heldAgeOf(orderOf([sent], [later]), now(17), options)).toMatchObject({ minutes: 12 });
  });

  it('has no age with nothing held, or with nothing of the order sent yet', () => {
    const plain = {
      ...orderOf([sent]),
      lines: [lineOf(1, 'Quesadilla', 6500, { sent_at: at(5) })],
    };
    expect(heldAgeOf(plain, now(17), options)).toBeNull();
    const none = { ...orderOf([]), lines: [lineOf(3, 'Huarache', 12000, { held: true })] };
    expect(heldAgeOf(none, now(17), options)).toBeNull();
  });
});

describe('when the held age turns amber (TM-2169)', () => {
  it('is calm while a sent dish is still in the kitchen', () => {
    expect(heldAgeOf(orderOf([sent]), now(17), options)?.late).toBe(false);
  });

  it('turns amber once every sent dish is Listo, and when it is served', () => {
    expect(heldAgeOf(orderOf([sent, ready]), now(17), options)?.late).toBe(true);
    expect(heldAgeOf(orderOf([sent, ready, served]), now(17), options)?.late).toBe(true);
  });

  it('a drink at the bar never holds it calm', () => {
    const drink = lineOf(4, 'Cerveza', 4000, { sent_at: at(5) });
    const barSent = ev('sent', 5, { station_id: BAR, line_ids: [line(4)] });
    expect(heldAgeOf(orderOf([sent, ready, barSent], [drink]), now(17), options)?.late).toBe(true);
  });
});

describe('the chip "Mandar 1 en espera" (TM-2169)', () => {
  it('offers the held plates only once the sent dishes are all done', () => {
    expect(heldSendTargets([orderOf([sent])], now(17), options)).toEqual([]);
    expect(heldSendTargets([orderOf([sent, ready])], now(17), options)).toEqual([
      { orderId: orderOf([]).id, lineIds: [line(3)], plates: 2 },
    ]);
  });

  it('leaves a sold-out dish out: it never goes', () => {
    const order = orderOf([sent, ready]);
    const lines = (order.lines ?? []).map((l) =>
      l.id === line(3) ? { ...l, menu_item_id: id(77) } : l,
    );
    expect(heldSendTargets([{ ...order, lines }], now(17), options, new Set([id(77)]))).toEqual([]);
  });
});
