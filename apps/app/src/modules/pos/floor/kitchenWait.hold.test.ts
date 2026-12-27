import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { waitingLines } from '../../../local/lineHold';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf } from './kitchenWait';

/**
 * #1714 with #1712: the tile's two counts never overlap. "2 de 3 listos" counts the plates the
 * kitchen has (sent); the mains held "En espera" are not in the kitchen, so they are in neither
 * number, and the tile's facts say "1 en espera" for them (the tile counts lines: #1726). Once
 * every sent dish is done the tile says "Lista para servir" while the mains still wait to be
 * fired.
 */
const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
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

function orderOf(events: OrderEvent[]): Order {
  const lines = [
    lineOf(1, 'Gringa', 6500, { qty: '2' as unknown as OrderLine['qty'], sent_at: at(5) }),
    lineOf(2, 'Taco al pastor', 2500, { sent_at: at(5) }),
    lineOf(3, 'Arrachera', 22000, { qty: '2' as unknown as OrderLine['qty'], held: true }),
  ];
  return { ...openOrderOf(1, { lines }), events };
}

const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1), line(2)] });
const now = T0_MS + 20 * MINUTE;

describe('"2 de 3 listos" and "en espera" on one tile (#1712, #1714)', () => {
  it('counts only the plates the kitchen has; the held mains are apart', () => {
    const order = orderOf([
      sent,
      ev('kitchen_ready', 12, { station_id: KITCHEN, line_ids: [line(1)] }),
    ]);
    expect(kitchenWaitOf([order], now, options)).toEqual({
      state: 'waiting',
      minutes: 15,
      slow: true,
      done: { ready: 2, total: 3 },
    });
    expect(waitingLines(order).map((l) => l.id)).toEqual([line(3)]);
  });

  it('every sent dish done: Lista para servir, the mains still en espera', () => {
    const order = orderOf([
      sent,
      ev('kitchen_ready', 12, { station_id: KITCHEN, line_ids: [line(1), line(2)] }),
    ]);
    expect(kitchenWaitOf([order], now, options)).toEqual({ state: 'ready' });
    expect(waitingLines(order)).toHaveLength(1);
  });
});
