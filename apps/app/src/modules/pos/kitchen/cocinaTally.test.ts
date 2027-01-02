import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import {
  kitchenTickets,
  recordKitchenReady,
  type KitchenLineView,
} from '../../../local/kitchenDocs';
import { addLine, type Actor, openOrder } from '../../../local/orderDocs';
import { MINUTE, T0_MS } from '../floor/orders.testing';
import { dishTally } from './cocinaTally';

/**
 * TM-2306 (waiter loop r162, proposed, recommended default): the "Por hacer" strip on Cocina adds
 * each dish across the open tickets of the station on screen, counting only the plates not yet
 * Listo, the most to make first. Pure, so the rules are pinned without a screen.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const COCINA = id(700);
const BARRA = id(701);
const STATIONS = [
  { id: COCINA, name: 'Cocina', kind: 'kitchen' },
  { id: BARRA, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const NOW = T0_MS + 10 * MINUTE;
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const WAITER: Actor = { by: id(300), deviceId: id(900), now: T0_MS };
const cook = (minutes: number): Actor => ({
  by: COOK,
  deviceId: id(901),
  now: T0_MS + minutes * MINUTE,
});

/** A table that sent `gringas` Gringas and one Pastor (`pastor` true) to `station`. */
function mesa(n: number, gringas: number, station: string, pastor = false): Order {
  const table = { id: id(600 + n), label: String(n) };
  let open = openOrder({ location: LOCATION, folio: `A-000${String(n)}`, table }, WAITER);
  open = addLine(open, { item: GRINGA, qty: gringas }, { ...WAITER, now: T0_MS + 1000 });
  if (pastor) open = addLine(open, { item: PASTOR }, { ...WAITER, now: T0_MS + 2000 });
  const ids = (open.lines ?? []).map((_, i) => id(1000 * n + i));
  const lines = (open.lines ?? []).map((line, i) => ({
    ...line,
    id: ids[i] ?? line.id,
    sent_at: at(1),
  }));
  const sent = {
    id: id(8800 + n),
    kind: 'sent',
    at: at(1),
    by: WAITER.by,
    device_id: id(900),
    data: { station_id: station, line_ids: ids },
  } as unknown as OrderEvent;
  return { ...open, lines, events: [...(open.events ?? []), sent] };
}

const tickets = (orders: Order[], station = COCINA) =>
  kitchenTickets(orders, STATIONS, station, NOW, STAFF);
const never = () => false;
/** What the screen reads when no tap is saving: the list's own state. */
const listDone = (_: unknown, line: KitchenLineView) => line.done;

describe('dishTally (TM-2306)', () => {
  it('adds a dish across tickets: eight tables of gringas read 18', () => {
    const orders = [2, 2, 2, 2, 2, 3, 1, 4].map((qty, i) => mesa(i + 1, qty, COCINA));
    expect(dishTally(tickets(orders), never)).toEqual([{ name: 'Gringa', count: 18 }]);
  });

  it('sorts by count, the most first, and keeps the first seen first on a tie', () => {
    const orders = [mesa(1, 1, COCINA, true), mesa(2, 6, COCINA, true), mesa(3, 1, COCINA)];
    expect(dishTally(tickets(orders), never)).toEqual([
      { name: 'Gringa', count: 8 },
      { name: 'Taco al pastor', count: 2 },
    ]);
    expect(dishTally(tickets([mesa(1, 1, COCINA, true)]), never).map((t) => t.name)).toEqual([
      'Gringa',
      'Taco al pastor',
    ]);
  });

  it('leaves out the plates already Listo, in the list and as the screen shows them', () => {
    const one = mesa(1, 2, COCINA, true);
    const [gringasLine] = one.lines ?? [];
    const marked = recordKitchenReady(
      one,
      { station_id: COCINA, line_ids: [gringasLine?.id ?? ''] },
      cook(3),
    );
    const orders = [marked, mesa(2, 4, COCINA)];
    expect(dishTally(tickets(orders), listDone)).toEqual([
      { name: 'Gringa', count: 4 },
      { name: 'Taco al pastor', count: 1 },
    ]);
    // A tap still saving shows the dish as done (or as back to make) before the list reads it.
    const shown = (_: unknown, line: KitchenLineView) =>
      line.name === 'Taco al pastor' || line.done;
    expect(dishTally(tickets(orders), shown)).toEqual([{ name: 'Gringa', count: 4 }]);
  });

  it('counts only the station on screen', () => {
    const orders = [mesa(1, 5, COCINA), mesa(2, 7, BARRA)];
    expect(dishTally(tickets(orders, COCINA), never)).toEqual([{ name: 'Gringa', count: 5 }]);
    expect(dishTally(tickets(orders, BARRA), never)).toEqual([{ name: 'Gringa', count: 7 }]);
  });

  it('is empty when nothing is left to make', () => {
    expect(dishTally([], never)).toEqual([]);
  });

  it('does not split a dish by its options or note, and skips struck, replaced and sold-out ones', () => {
    const base: KitchenLineView = {
      id: 'a',
      qty: '2',
      name: 'Gringa',
      modifiers: [],
      note: null,
      allergy: null,
      seat: null,
      voided: false,
      soldOut: false,
      replaced: false,
      done: false,
      doneBy: [],
      plates: 2,
      movable: true,
      change: null,
    };
    const ticket = {
      lines: [
        base,
        { ...base, id: 'b', note: 'sin cebolla', modifiers: ['Queso'] },
        { ...base, id: 'c', voided: true },
        { ...base, id: 'd', replaced: true },
        { ...base, id: 'e', soldOut: true },
        { ...base, id: 'f', qty: '0.35 kg', plates: 1 },
      ],
    } as unknown as Parameters<typeof dishTally>[0][number];
    expect(dishTally([ticket], never)).toEqual([{ name: 'Gringa', count: 4 }]);
  });
});
