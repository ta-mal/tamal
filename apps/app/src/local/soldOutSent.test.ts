import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { id } from './fixtures.testing';
import { soldOutSentDishes, soldOutSentLines } from './soldOutSent';

/**
 * #1903 (proposed, recommended default "avisar-meseros", waiter loop r68): a dish already sent
 * that ran out before the kitchen finished it is marked on every tablet, derived from the menu's
 * sold-out mark: never a dish the cook already marked done or the waiter served.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const POZOLE = id(601);
const TACO = id(602);
const OUT: ReadonlySet<string> = new Set([POZOLE]);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8800 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data,
  }) as unknown as OrderEvent;

const pozole = (extra: Partial<OrderLine> = {}) =>
  lineOf(1, 'Pozole', 9000, { menu_item_id: POZOLE, sent_at: at(5), ...extra });
const taco = lineOf(2, 'Taco al pastor', 2500, { menu_item_id: TACO, sent_at: at(5) });
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [id(901), id(902)] });

function orderOf(lines: OrderLine[], events: OrderEvent[] = [sent]): Order {
  return { ...openOrderOf(1, { lines }), events };
}

const names = (order: Order, out: ReadonlySet<string> = OUT) =>
  soldOutSentLines(order, out, STAFF).map((line) => line.name);

describe('a sent dish that ran out (#1903)', () => {
  it('marks a sent dish not done yet whose dish is agotado now', () => {
    expect(names(orderOf([pozole(), taco]))).toEqual(['Pozole']);
  });

  it('never marks a dish the cook marked done before it ran out', () => {
    const done = ev('kitchen_ready', 9, { station_id: KITCHEN, line_ids: [id(901)] });
    expect(names(orderOf([pozole(), taco], [sent, done]))).toEqual([]);
  });

  it('never marks a dish the waiter already served', () => {
    const served = ev('served', 12, { line_ids: [id(901)] });
    expect(names(orderOf([pozole(), taco], [sent, served]))).toEqual([]);
  });

  it('marks it again once the cook takes the "Listo" back', () => {
    const done = ev('kitchen_ready', 9, { station_id: KITCHEN, line_ids: [id(901)] });
    const back = ev('kitchen_recalled', 10, { station_id: KITCHEN, event_ids: [done.id] });
    expect(names(orderOf([pozole(), taco], [sent, done, back]))).toEqual(['Pozole']);
  });

  it('leaves out an unsent line, a voided one and a dish back for sale', () => {
    expect(names(orderOf([pozole({ sent_at: null })]))).toEqual([]);
    const voided = pozole({ void: { at: at(8) } as unknown as NonNullable<OrderLine['void']> });
    expect(names(orderOf([voided]))).toEqual([]);
    expect(names(orderOf([pozole()]), new Set())).toEqual([]);
  });

  it('says nothing on an order that is no longer open', () => {
    expect(names({ ...orderOf([pozole()]), status: 'closed' })).toEqual([]);
    expect(names({ ...orderOf([pozole()]), status: 'cancelled' })).toEqual([]);
  });

  it('names each dish once for a table, in the order of its lines', () => {
    const second = lineOf(3, 'Pozole', 9000, { menu_item_id: POZOLE, sent_at: at(7) });
    const gringa = lineOf(4, 'Gringa', 6500, { menu_item_id: TACO, sent_at: at(7) });
    const both: ReadonlySet<string> = new Set([POZOLE, TACO]);
    const orders = [orderOf([pozole(), second]), { ...orderOf([gringa]), id: id(502) }];
    expect(soldOutSentDishes(orders, both, STAFF)).toEqual(['Pozole', 'Gringa']);
    expect(soldOutSentDishes(orders, new Set(), STAFF)).toEqual([]);
  });
});
