import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { id } from './fixtures.testing';
import { allVoided, kitchenTickets } from './kitchenDocs';
import { readyTickets } from './kitchenListas';

/**
 * TM-1960 (proposed, recommended default, waiter loop r84): a ticket whose dishes are all voided
 * is cleared with "Quitar", not "Listo": its "Listo" fact is the same, but Listas reads it
 * "Anulada". A ticket with some dishes voided: "Listo" names only the live dishes, and the voided
 * one never holds the ticket back. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const now = T0_MS + 20 * MINUTE;
const GONE = { reason_code: 'wrong', at: at(8), by: COOK } as unknown as NonNullable<
  OrderLine['void']
>;

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8700 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data,
  }) as unknown as OrderEvent;

/** Dish 1 (Gringa) and dish 2 (Taco) sent together; `voided` names those voided after. */
function orderOf(voided: number[], readyIds: string[] = [], readyMin = 10): Order {
  const lines = [1, 2].map((n) =>
    lineOf(n, n === 1 ? 'Gringa' : 'Taco', 6500, {
      sent_at: at(5),
      void: voided.includes(n) ? GONE : null,
    }),
  );
  const events = [
    ev('sent', 5, { station_id: KITCHEN, line_ids: lines.map((l) => l.id) }),
    ...(readyIds.length === 0
      ? []
      : [ev('kitchen_ready', readyMin, { station_id: KITCHEN, line_ids: readyIds })]),
  ];
  return { ...openOrderOf(1, { lines }), events };
}
const pending = (order: Order) => kitchenTickets([order], STATIONS, KITCHEN, now, STAFF);
const listas = (order: Order) => readyTickets([order], STATIONS, KITCHEN, now, STAFF);
const DISH1 = id(901);
const DISH2 = id(902);

describe('a ticket of voided dishes only (TM-1960)', () => {
  it('shows every dish voided and still names them, so "Quitar" can clear the ticket', () => {
    const [ticket] = pending(orderOf([1, 2]));
    expect(ticket?.lines.every((l) => l.voided)).toBe(true);
    expect(allVoided(ticket?.lines ?? [])).toBe(true);
    expect(ticket?.lineIds.sort()).toEqual([DISH1, DISH2]);
  });

  it('once cleared it leaves Cocina and Listas lists it as voided, not ready', () => {
    const order = orderOf([1, 2], [DISH1, DISH2]);
    expect(pending(order)).toHaveLength(0);
    const [row] = listas(order);
    expect(row?.voided).toBe(true);
  });
});

describe('dishes cooked and voided after (TM-1960)', () => {
  it('Listas does not call a ticket "anulada" when the "Listo" came before the void', () => {
    const [row] = listas(orderOf([1, 2], [DISH1, DISH2], 6));
    expect(row?.voided).toBe(false);
  });
});

describe('a ticket of some voided dishes (TM-1960)', () => {
  it('"Listo" names only the live dish', () => {
    const [ticket] = pending(orderOf([1]));
    expect(allVoided(ticket?.lines ?? [])).toBe(false);
    expect(ticket?.lineIds).toEqual([DISH2]);
  });

  it('that "Listo" clears the ticket: the voided dish does not hold it back', () => {
    const order = orderOf([1], [DISH2]);
    expect(pending(order)).toHaveLength(0);
    const [row] = listas(order);
    expect(row?.voided).toBe(false);
    expect(row?.lines.map((l) => l.voided)).toEqual([true, false]);
  });

  it('a ready dish is never counted for the voided one', () => {
    const order = orderOf([1], [DISH2]);
    const [row] = listas(order);
    expect(row?.lines.find((l) => l.id === DISH1)?.done).toBe(false);
  });
});
