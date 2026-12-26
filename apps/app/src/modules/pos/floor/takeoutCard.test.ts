import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { dishSummary, takeoutKitchen, takeoutsReadyFirst } from './takeoutCard';

/**
 * #1600: a take-out card in "Sin mesa" says what is in the bag (a one-line dish summary) and,
 * when Cocina has marked every dish "Listo", that it is ready, by the tile's own rule: an
 * unproven "Listo" never counts. Ready cards come first and are never folded behind "Ver todos".
 * Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const now = T0_MS + 20 * MINUTE;

let serial = 0;
const ev = (kind: string, minutes: number, lineIds: string[], extra: object = {}) =>
  ({
    id: id(8200 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data: { station_id: KITCHEN, line_ids: lineIds },
    ...extra,
  }) as unknown as OrderEvent;

/** A take-out named `name` (or not) with one dish, sent at minute 5, "Listo" per `ready`. */
function takeout(
  n: number,
  options: { name?: string; ready?: false | 'proven' | 'unproven'; dishes?: string[] } = {},
): Order {
  const dishes = options.dishes ?? ['Gringa de pastor'];
  const lines = dishes.map((dish, i) => lineOf(n * 10 + i, dish, 8500, { sent_at: at(5) }));
  const ids = lines.map((line) => line.id);
  const events = [ev('sent', 5, ids)];
  if (options.ready === 'proven') events.push(ev('kitchen_ready', 12, ids));
  if (options.ready === 'unproven') events.push(ev('kitchen_ready', 12, ids, { unproven: true }));
  return {
    ...openOrderOf(n, { channel: 'takeout', lines }),
    name: options.name ?? null,
    events,
  };
}

const kitchen = { stations: STATIONS, kitchen: STAFF };

describe('what the card says about the kitchen', () => {
  it('a take-out Cocina marked "Listo" is ready', () => {
    expect(takeoutKitchen(takeout(1, { ready: 'proven' }), now, kitchen)).toEqual({
      state: 'ready',
    });
  });

  it('a "Listo" the server could not prove never shows as ready', () => {
    const wait = takeoutKitchen(takeout(1, { ready: 'unproven' }), now, kitchen);
    expect(wait?.state).toBe('waiting');
  });

  it('a take-out still in the kitchen shows the wait; one not sent shows nothing', () => {
    expect(takeoutKitchen(takeout(1, { ready: false }), now, kitchen)).toMatchObject({
      state: 'waiting',
      minutes: 15,
    });
    expect(takeoutKitchen(openOrderOf(2, { channel: 'takeout' }), now, kitchen)).toBeNull();
  });
});

describe('the one-line dish summary', () => {
  it('names each dish with its quantity', () => {
    expect(dishSummary(takeout(1, { dishes: ['Gringa de pastor', 'Cerveza Corona'] }))).toBe(
      '1 Gringa de pastor · 1 Cerveza Corona',
    );
  });

  it('joins the same dish added twice and cuts with "…" after two dishes', () => {
    expect(dishSummary(takeout(1, { dishes: ['Gringa', 'Gringa'] }))).toBe('2 Gringa');
    expect(dishSummary(takeout(1, { dishes: ['Gringa', 'Corona', 'Flan'] }))).toBe(
      '1 Gringa · 1 Corona · …',
    );
  });

  it('a dish sold by weight keeps its kilos, even a whole number of them', () => {
    const base = takeout(1, { dishes: ['Carne asada'] });
    const [line] = base.lines ?? [];
    if (line === undefined) throw new Error('fixture');
    const kilos = { ...line, qty: '2' as unknown as OrderLine['qty'], sold_by_weight: true };
    const again = { ...kilos, id: id(950) };
    expect(dishSummary({ ...base, lines: [kilos] })).toBe('2 kg Carne asada');
    expect(dishSummary({ ...base, lines: [kilos, again] })).toBe(
      '2 kg Carne asada · 2 kg Carne asada',
    );
  });

  it('leaves out a voided dish and says nothing for an empty order', () => {
    const order = takeout(1, { dishes: ['Gringa', 'Corona'] });
    const [first, second] = order.lines ?? [];
    if (first === undefined || second === undefined) throw new Error('fixture');
    const voided = { ...order, lines: [first, { ...second, void: { at: at(6) } }] } as Order;
    expect(dishSummary(voided)).toBe('1 Gringa');
    expect(dishSummary({ ...order, lines: [] })).toBe('');
  });
});

describe('the order of the cards and how many show', () => {
  const luis = takeout(1, { name: 'Luis', ready: 'proven' });
  const marta = takeout(2, { name: 'Marta', ready: false });
  const bare = takeout(3, { ready: 'proven' });
  const forged = takeout(4, { name: 'Pepe', ready: 'unproven' });
  const rest = takeout(5, { name: 'Ana', ready: false });

  it("ready cards come first, each group in the floor's own order", () => {
    const { ordered } = takeoutsReadyFirst([marta, bare, forged, luis, rest], now, kitchen);
    expect(ordered.map((o) => o.id)).toEqual([luis.id, bare.id, marta.id, forged.id, rest.id]);
  });

  it('every ready card shows, however many; otherwise the first two', () => {
    const plain = (n: number, ready: false | 'proven') => takeout(n, { ready });
    const quiet = [plain(11, false), plain(12, false), plain(13, false)];
    const ready = [plain(14, 'proven'), plain(15, 'proven')];
    expect(takeoutsReadyFirst([...quiet, plain(17, 'proven')], now, kitchen).shown).toBe(2);
    expect(takeoutsReadyFirst([...quiet, ...ready, plain(16, 'proven')], now, kitchen).shown).toBe(
      3,
    );
    expect(takeoutsReadyFirst(quiet, now, kitchen).shown).toBe(2);
  });

  // #1649: a name or a pickup time is what tells the bag apart: never behind "Ver todos".
  it('named take-outs show without "Ver todos"', () => {
    const plain = [takeout(11), takeout(12), takeout(13)];
    expect(takeoutsReadyFirst([...plain, marta, rest, forged], now, kitchen).shown).toBe(3);
    expect(takeoutsReadyFirst([...plain, marta, rest, luis], now, kitchen).shown).toBe(3);
    expect(takeoutsReadyFirst([...plain, takeout(14, { name: '   ' })], now, kitchen).shown).toBe(
      2,
    );
  });

  it('take-outs for later come after the ready ones, soonest pickup first, then the named', () => {
    const later = { ...takeout(7), pickup_at: at(90) };
    const sooner = { ...takeout(8), pickup_at: at(60) };
    const synced = { ...takeout(9), pickup_at: at(120), pickup_due_at: at(40) };
    const plain = takeout(10);
    const { ordered, shown } = takeoutsReadyFirst(
      [plain, later, marta, sooner, luis, synced],
      now,
      kitchen,
    );
    expect(ordered.map((o) => o.id)).toEqual(
      [luis, synced, sooner, later, marta, plain].map((o) => o.id),
    );
    expect(shown).toBe(5);
  });
});
