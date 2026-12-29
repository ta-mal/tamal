import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { kitchenWaitOf } from './kitchenWait';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';

/**
 * TM-1960: a ticket with a voided dish and a live one. The cook's "Listo" names only the live
 * dish (a voided one is never marked ready), and the table's tile still reads "Lista para
 * servir" once that dish is ready. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const GONE = { reason_code: 'wrong', at: at(8), by: COOK } as unknown as NonNullable<
  OrderLine['void']
>;
const DISH1 = id(901);
const DISH2 = id(902);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8800 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data,
  }) as unknown as OrderEvent;

function orderOf(readyIds: string[]): Order {
  const lines = [
    lineOf(1, 'Gringa', 6500, { sent_at: at(5), void: GONE }),
    lineOf(2, 'Taco', 4000, { sent_at: at(5), void: null }),
  ];
  const events = [
    ev('sent', 5, { station_id: KITCHEN, line_ids: [DISH1, DISH2] }),
    ...(readyIds.length === 0
      ? []
      : [ev('kitchen_ready', 12, { station_id: KITCHEN, line_ids: readyIds })]),
  ];
  return { ...openOrderOf(1, { lines }), events };
}

const now = T0_MS + 20 * MINUTE;
const tile = (order: Order) => kitchenWaitOf([order], now, { stations: STATIONS, kitchen: STAFF });

describe('the tile of a ticket with a voided dish (TM-1960)', () => {
  it('waits while the live dish is not ready', () => {
    expect(tile(orderOf([]))?.state).toBe('waiting');
  });

  it('is ready once "Listo" names only the live dish', () => {
    expect(tile(orderOf([DISH2]))).toEqual({ state: 'ready' });
  });
});
