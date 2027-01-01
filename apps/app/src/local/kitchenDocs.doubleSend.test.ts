import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { kitchenWaitOf } from '../modules/pos/floor/kitchenWait';
import { lineOf, MINUTE, openOrderOf, T0_MS } from '../modules/pos/floor/orders.testing';
import { id } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { readyTickets } from './kitchenListas';

/**
 * TM-2126 (waiter loop r122): Ana and Marisol tap "Enviar" on Mesa 6 1.5 s apart, before either
 * tablet pulled the other's send. The order keeps both `sent` events and the dish's earliest
 * `sent_at`; Cocina, Barra, Listas and the table's tile draw the dish once, from the earliest send
 * of its station, in either order of arrival. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const BAR = id(701);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const ANA = id(311);
const MARISOL = id(312);
const STAFF = new Map([
  [ANA, true],
  [MARISOL, true],
]);
const now = T0_MS + 20 * MINUTE;
const GRINGA = lineOf(1, 'Gringa', 8500, { sent_at: at(5) });
const BEER = lineOf(2, 'Cerveza', 4500, { sent_at: at(5) });
const A_SENDS = 5;
const B_SENDS = 5 + 1.5 / 60;

const sent = (
  n: number,
  by: string,
  minutes: number,
  station: string,
  lines: readonly OrderLine[],
): OrderEvent =>
  ({
    id: id(8900 + n),
    kind: 'sent',
    at: at(minutes),
    by,
    device_id: id(by === ANA ? 321 : 322),
    data: { station_id: station, line_ids: lines.map((l) => l.id) },
  }) as unknown as OrderEvent;

const ready = (n: number, minutes: number, lines: readonly OrderLine[]): OrderEvent =>
  ({
    id: id(8950 + n),
    kind: 'kitchen_ready',
    at: at(minutes),
    by: ANA,
    data: { station_id: KITCHEN, line_ids: lines.map((l) => l.id) },
  }) as unknown as OrderEvent;

const orderOf = (events: OrderEvent[], lines: OrderLine[] = [GRINGA]): Order => ({
  ...openOrderOf(6, { lines }),
  events,
});
const both = (a: OrderEvent, b: OrderEvent): OrderEvent[][] => [
  [a, b],
  [b, a],
];
const cocina = (order: Order, station = KITCHEN) =>
  kitchenTickets([order], STATIONS, station, now, STAFF);

describe('two tablets send one dish (TM-2126)', () => {
  const ana = sent(1, ANA, A_SENDS, KITCHEN, [GRINGA]);
  const marisol = sent(2, MARISOL, B_SENDS, KITCHEN, [GRINGA]);

  it('Cocina draws one ticket and no "Adición", in either order of arrival', () => {
    for (const events of both(ana, marisol)) {
      const tickets = cocina(orderOf(events));
      expect(tickets).toHaveLength(1);
      expect(tickets[0]?.key).toBe(`${openOrderOf(6).id}:${ana.id}`);
      expect(tickets[0]?.lines.map((l) => l.name)).toEqual(['Gringa']);
      expect(tickets[0]?.addition).toBe(false);
    }
  });

  it('the earlier clock draws it whichever tablet it is', () => {
    const early = sent(3, MARISOL, A_SENDS - 0.1, KITCHEN, [GRINGA]);
    for (const events of both(ana, early)) {
      expect(cocina(orderOf(events)).map((t) => t.key)).toEqual([
        `${openOrderOf(6).id}:${early.id}`,
      ]);
    }
  });

  it('Listas lists it once after its "Listo"', () => {
    for (const events of both(ana, marisol)) {
      const order = orderOf([...events, ready(1, 9, [GRINGA])]);
      expect(cocina(order)).toHaveLength(0);
      expect(readyTickets([order], STATIONS, KITCHEN, now, STAFF)).toHaveLength(1);
    }
  });

  it("the table's tile counts the dish as one plate", () => {
    const taco = lineOf(3, 'Taco', 2500, { sent_at: at(5) });
    const anaBoth = sent(6, ANA, A_SENDS, KITCHEN, [GRINGA, taco]);
    for (const events of both(anaBoth, marisol)) {
      const order = orderOf([...events, ready(2, 9, [GRINGA])], [GRINGA, taco]);
      expect(kitchenWaitOf([order], now, { stations: STATIONS, kitchen: STAFF })).toMatchObject({
        state: 'waiting',
        done: { ready: 1, total: 2 },
      });
    }
  });

  it('Barra draws one ticket too', () => {
    const anaBar = sent(4, ANA, A_SENDS, BAR, [BEER]);
    const marisolBar = sent(5, MARISOL, B_SENDS, BAR, [BEER]);
    for (const events of both(anaBar, marisolBar)) {
      expect(cocina(orderOf(events, [BEER]), BAR)).toHaveLength(1);
    }
  });
});

describe('a send with new and already sent dishes (TM-2126)', () => {
  it('draws an "Adición" with only the new dish', () => {
    const ana = sent(1, ANA, A_SENDS, KITCHEN, [GRINGA]);
    const marisol = sent(2, MARISOL, B_SENDS, KITCHEN, [GRINGA, BEER]);
    for (const events of both(ana, marisol)) {
      const tickets = cocina(orderOf(events, [GRINGA, BEER]));
      expect(tickets.map((t) => t.lines.map((l) => l.name))).toEqual([['Gringa'], ['Cerveza']]);
      expect(tickets.map((t) => t.addition)).toEqual([false, true]);
      expect(tickets[1]?.lineIds).toEqual([BEER.id]);
    }
  });
});
