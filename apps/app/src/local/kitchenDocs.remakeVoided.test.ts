import type { DecimalString, Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { id } from './fixtures.testing';
import { allVoided, kitchenTickets } from './kitchenDocs';

/**
 * TM-2195 (proposed, recommended default, waiter loop r140): a REHACER of a dish that was voided
 * reads as cancelled on Cocina ("Rehacer cancelado · platillo anulado"), never as work to do: it
 * replaces nothing, carries no change or reason to cook, and its only button clears it. Fixed
 * clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const WAITER = id(311);
const MANAGER = id(312);
const STAFF = new Map([[WAITER, false]]);
const LINE = id(901);

const sent = {
  id: id(8601),
  kind: 'sent',
  at: at(5),
  by: WAITER,
  data: { station_id: KITCHEN, line_ids: [LINE] },
} as unknown as OrderEvent;
const remake = (minutes: number) =>
  ({
    id: id(8602),
    kind: 'line_remade',
    at: at(minutes),
    by: WAITER,
    note: 'Sin cebolla',
    reason_code: 'mal_hecho',
    data: { line_id: LINE, station_id: KITCHEN },
  }) as unknown as OrderEvent;

function orderOf(voidAt: number | null, events: OrderEvent[]): Order {
  const voided =
    voidAt === null
      ? null
      : { at: at(voidAt), by: MANAGER, reason_code: 'wrong_item', was_prepared: false };
  const dish = lineOf(1, 'Gringa de pastor', 8500, { sent_at: at(5), void: voided });
  return { ...openOrderOf(1, { lines: [dish] }), events };
}

const now = T0_MS + 20 * MINUTE;
const remakeTicket = (order: Order) =>
  kitchenTickets([order], STATIONS, KITCHEN, now, STAFF).find((t) => t.remake !== null);

describe('a REHACER of a voided dish reads as cancelled (TM-2195)', () => {
  it('a remake made after another tablet voided the dish', () => {
    const ticket = remakeTicket(orderOf(7, [sent, remake(9)]));
    expect(ticket?.remake).toEqual({
      change: null,
      reason: null,
      replaces: false,
      cancelled: true,
    });
    expect(ticket?.lines.every((line) => line.voided)).toBe(true);
    expect(allVoided(ticket?.lines ?? [])).toBe(true);
  });

  it('a remade dish a manager voided afterwards reads the same: nothing to cook', () => {
    const ticket = remakeTicket(orderOf(11, [sent, remake(9)]));
    expect(ticket?.remake?.cancelled).toBe(true);
    expect(ticket?.remake?.replaces).toBe(false);
  });

  it('a partial void leaves part of the dish: its REHACER is not read as cancelled', () => {
    const voided = { at: at(7), by: MANAGER, reason_code: 'wrong_item', was_prepared: false };
    const two = lineOf(1, 'Gringa de pastor', 8500, {
      qty: '2' as DecimalString,
      sent_at: at(5),
      void: voided,
    });
    // #1302: the rest of the dish, made by the void's person at the void's instant.
    const rest = lineOf(2, 'Gringa de pastor', 8500, {
      qty: '1' as DecimalString,
      sent_at: at(5),
      created_by: MANAGER,
      created_at: at(7),
    });
    const order = { ...openOrderOf(1, { lines: [two, rest] }), events: [sent, remake(9)] };
    expect(remakeTicket(order)?.remake?.cancelled).toBe(false);
  });

  it('a remake of a dish still on the bill is work to do, as before', () => {
    const ticket = remakeTicket(orderOf(null, [sent, remake(9)]));
    expect(ticket?.remake?.cancelled).toBe(false);
    expect(ticket?.remake?.change).toBe('Sin cebolla');
    expect(ticket?.remake?.replaces).toBe(true);
  });
});
