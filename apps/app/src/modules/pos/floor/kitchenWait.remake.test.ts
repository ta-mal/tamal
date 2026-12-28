import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf, servedTargets } from './kitchenWait';

/**
 * #1605 (part 2): a "Rehacer" of a dish already marked Listo or already served is a REHACER of its
 * own on Cocina (#1685). The table's tile says "En cocina" again, counting from the Rehacer, until
 * that REHACER has its "Listo"; then "Lista para servir", whose tap names the REHACER it serves.
 * Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const BAR = id(701);
const GRILL = id(702);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
  { id: GRILL, name: 'Parrilla', kind: 'kitchen' },
] as unknown as Station[];
const COOK = id(310);
const WAITER = id(311);
const STAFF = new Map([
  [COOK, true],
  [WAITER, false],
]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({ id: id(8600 + (serial += 1)), kind, at: at(minutes), by, data }) as unknown as OrderEvent;
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1), line(2)] });
const readyAll = ev('kitchen_ready', 8, { station_id: KITCHEN, line_ids: [line(1), line(2)] });
const servedAll = ev('served', 9, { line_ids: [line(1), line(2)] }, WAITER);
const remake = ev('line_remade', 12, { line_id: line(1), station_id: KITCHEN }, WAITER);
const readyOf = (of: OrderEvent, minutes = 16, station = KITCHEN) =>
  ev('kitchen_ready', minutes, { station_id: station, line_ids: [], remake_ids: [of.id] });
const servedOf = (of: OrderEvent, lineIds: string[], minutes = 17) =>
  ev('served', minutes, { line_ids: lineIds, remake_ids: [of.id] }, WAITER);

function orderOf(events: OrderEvent[], lines?: OrderLine[]): Order {
  const dishes = lines ?? [
    lineOf(1, 'Gringa', 6500, { sent_at: at(5) }),
    lineOf(2, 'Taco', 3000, { sent_at: at(5) }),
  ];
  return { ...openOrderOf(1, { lines: dishes }), events };
}

const now = T0_MS + 20 * MINUTE;
const options = { stations: STATIONS, kitchen: STAFF };
const tile = (order: Order) => kitchenWaitOf([order], now, options);
const targets = (order: Order) =>
  servedTargets([order], now, STATIONS, STAFF).map((t) => ({
    ...t,
    lineIds: [...t.lineIds].sort(),
    ...(t.remakeIds === undefined ? {} : { remakeIds: [...t.remakeIds].sort() }),
  }));
const cooking = { state: 'waiting', minutes: 8, slow: false };
// #1712: the Taco is done and not served yet; the Gringa's REHACER cooks.
const tacoDone = { ...cooking, done: { ready: 1, total: 2 } };

describe('a Rehacer after the Listo brings "En cocina" back on the tile (#1605)', () => {
  it('waits from the Rehacer until its REHACER is Listo, then serves the REHACER', () => {
    expect(tile(orderOf([sent, readyAll]))).toEqual({ state: 'ready' });
    const remade = orderOf([sent, readyAll, remake]);
    expect(tile(remade)).toEqual(tacoDone);
    // Nothing to serve while the REHACER cooks: the first Gringa went bad.
    expect(servedTargets([remade], now, STATIONS, STAFF)).toEqual([]);
    const done = orderOf([sent, readyAll, remake, readyOf(remake)]);
    expect(tile(done)).toEqual({ state: 'ready' });
    expect(targets(done)).toEqual([
      { orderId: done.id, lineIds: [line(1), line(2)], remakeIds: [remake.id] },
    ]);
    const served = orderOf([sent, readyAll, remake, readyOf(remake), servedOf(remake, [line(1)])]);
    expect(tile(served)?.state).not.toBe('waiting');
  });

  it('a REHACER Listo taken back with "Volver a cocina" cooks again', () => {
    const ready = readyOf(remake);
    const recall = ev('kitchen_recalled', 17, { station_id: KITCHEN, event_ids: [ready.id] });
    expect(tile(orderOf([sent, readyAll, remake, ready, recall]))).toEqual(tacoDone);
  });

  it('a Rehacer of a dish already served waits again, then clears once served', () => {
    expect(tile(orderOf([sent, readyAll, servedAll]))).toBeNull();
    expect(tile(orderOf([sent, readyAll, servedAll, remake]))).toEqual(cooking);
    const done = orderOf([sent, readyAll, servedAll, remake, readyOf(remake)]);
    expect(tile(done)).toEqual({ state: 'ready' });
    expect(targets(done)).toEqual([
      { orderId: done.id, lineIds: [line(1)], remakeIds: [remake.id] },
    ]);
    const after = [sent, readyAll, servedAll, remake, readyOf(remake), servedOf(remake, [line(1)])];
    expect(tile(orderOf(after))).toBeNull();
  });

  it('a Rehacer served with no Listo (a station that skips it) waits for its Listo', () => {
    // #1685: served with no Listo; the REHACER still cooks.
    expect(tile(orderOf([sent, servedAll, remake]))).toEqual(cooking);
  });

  it('this tablet’s own "Lista para servir" not saved yet clears the REHACER too', () => {
    const done = orderOf([sent, readyAll, servedAll, remake, readyOf(remake)]);
    const [target] = servedTargets([done], now, STATIONS, STAFF);
    // What the floor holds after the tap: the tap's dishes and REHACERs.
    const held = new Set([...(target?.lineIds ?? []), ...(target?.remakeIds ?? [])]);
    expect(kitchenWaitOf([done], now, { ...options, served: held })).toBeNull();
  });

  it('a Rehacer after this tablet’s tap was saved still waits (the tap’s ids stay held)', () => {
    // The floor keeps a saved tap's ids held until it is left: the Gringa's line among them.
    const held = new Set([line(1), line(2)]);
    const order = orderOf([sent, readyAll, servedAll, remake]);
    expect(kitchenWaitOf([order], now, { ...options, served: held })).toEqual(cooking);
  });

  it('a dish sent more than a shift ago, replaced while open, waits for its REHACER', () => {
    // Cocina no longer lists the first ticket, but lists the REHACER that replaced it (#1673).
    const old = ev('sent', -13 * 60, { station_id: KITCHEN, line_ids: [line(1)] });
    const lines = [lineOf(1, 'Gringa', 6500, { sent_at: at(-13 * 60) })];
    expect(tile(orderOf([old, remake], lines))).toEqual(cooking);
    expect(tile(orderOf([old, remake, readyOf(remake)], lines))).toEqual({ state: 'ready' });
  });

  it('a REHACER at the bar never holds the tile up', () => {
    const atBar = ev('line_remade', 12, { line_id: line(1), station_id: BAR }, WAITER);
    expect(tile(orderOf([sent, readyAll, atBar]))).toEqual({ state: 'ready' });
  });

  it('a REHACER older than a shift is gone, as on Cocina', () => {
    const old = ev('line_remade', -13 * 60, { line_id: line(1), station_id: KITCHEN }, WAITER);
    expect(tile(orderOf([sent, readyAll, servedAll, old]))).toBeNull();
  });

  it('a dish taken off after its Rehacer waits for nothing', () => {
    const lines = [
      lineOf(1, 'Gringa', 6500, { sent_at: at(5), void: { at: at(13) } } as Partial<OrderLine>),
      lineOf(2, 'Taco', 3000, { sent_at: at(5) }),
    ];
    expect(tile(orderOf([sent, readyAll, servedAll, remake], lines))).toBeNull();
  });

  it('a second Rehacer after the first REHACER went to the table waits again (a chain)', () => {
    // The first Rehacer replaced the open ticket (#1673); it was Listo and served (#1685).
    const first = ev('line_remade', 6, { line_id: line(1), station_id: KITCHEN }, WAITER);
    const readyRest = ev('kitchen_ready', 7, { station_id: KITCHEN, line_ids: [line(2)] });
    const readyFirst = readyOf(first, 8);
    const servedFirst = ev(
      'served',
      9,
      { line_ids: [line(1), line(2)], remake_ids: [first.id] },
      WAITER,
    );
    const base = [sent, first, readyRest, readyFirst, servedFirst];
    expect(tile(orderOf(base))).toBeNull();
    const again = ev(
      'line_remade',
      12,
      { line_id: line(1), station_id: KITCHEN, replaces: first.id },
      WAITER,
    );
    expect(tile(orderOf([...base, again]))).toEqual(cooking);
    expect(tile(orderOf([...base, again, readyOf(again)]))).toEqual({ state: 'ready' });
  });
});

describe('with dishes done one by one (#1712)', () => {
  it('the remade dish counts once, as the REHACER', () => {
    const doneFirst = ev('kitchen_ready', 8, { station_id: KITCHEN, line_ids: [line(1)] });
    // The Gringa was done and is remade; the Taco is not done yet: nothing is ready.
    expect(tile(orderOf([sent, doneFirst, remake]))).toEqual({
      state: 'waiting',
      minutes: 15,
      slow: true,
    });
    const doneRest = ev('kitchen_ready', 14, { station_id: KITCHEN, line_ids: [line(2)] });
    expect(tile(orderOf([sent, doneFirst, remake, doneRest]))).toEqual({
      ...cooking,
      done: { ready: 1, total: 2 },
    });
    expect(tile(orderOf([sent, doneFirst, remake, doneRest, readyOf(remake)]))).toEqual({
      state: 'ready',
    });
  });
});

describe('a combo’s parts (#1725)', () => {
  // Gringa con agua and a salsa from Parrilla: the dish at Cocina, the drink at Barra.
  const combo = lineOf(1, 'Combo', 9000, {
    sent_at: at(5),
    modifiers: [
      { name: 'Agua', station_id: BAR },
      { name: 'Salsa asada', station_id: GRILL },
    ],
  } as Partial<OrderLine>);
  const lines = [combo];
  const sentKitchen = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1)] });
  const sentGrill = ev('sent', 5, { station_id: GRILL, line_ids: [line(1)] });
  const sentBar = ev('sent', 5, { station_id: BAR, line_ids: [line(1)] });
  const readyKitchen = ev('kitchen_ready', 8, { station_id: KITCHEN, line_ids: [line(1)] });
  const readyGrill = ev('kitchen_ready', 8, { station_id: GRILL, line_ids: [line(1)] });
  const readyBar = ev('kitchen_ready', 8, { station_id: BAR, line_ids: [line(1)] });
  const base = [sentKitchen, sentGrill, sentBar, readyKitchen, readyGrill, readyBar];

  it('a Rehacer of the dish’s part waits for its REHACER', () => {
    const dish = ev('line_remade', 12, { line_id: line(1), station_id: KITCHEN }, WAITER);
    expect(tile(orderOf(base, lines))).toEqual({ state: 'ready' });
    // Parrilla's part stays done; Cocina's part cooks again.
    expect(tile(orderOf([...base, dish], lines))).toEqual({
      ...cooking,
      done: { ready: 1, total: 2 },
    });
    expect(tile(orderOf([...base, dish, readyOf(dish)], lines))).toEqual({ state: 'ready' });
  });

  it('a Rehacer of another kitchen part waits for that part only', () => {
    const grill = ev('line_remade', 12, { line_id: line(1), station_id: GRILL }, WAITER);
    expect(tile(orderOf([...base, grill], lines))).toEqual({
      ...cooking,
      done: { ready: 1, total: 2 },
    });
    expect(tile(orderOf([...base, grill, readyOf(grill, 16, GRILL)], lines))).toEqual({
      state: 'ready',
    });
  });

  it('a Rehacer of the drink at Barra leaves the tile ready', () => {
    const drink = ev('line_remade', 12, { line_id: line(1), station_id: BAR }, WAITER);
    expect(tile(orderOf([...base, drink], lines))).toEqual({ state: 'ready' });
  });

  it('a Rehacer of a part still open waits for both tickets (it replaces nothing)', () => {
    const open = [sentKitchen, sentGrill, readyGrill];
    const dish = ev('line_remade', 12, { line_id: line(1), station_id: KITCHEN }, WAITER);
    expect(tile(orderOf([...open, dish, readyOf(dish)], lines))?.state).toBe('waiting');
    expect(tile(orderOf([...open, dish, readyOf(dish), readyKitchen], lines))).toEqual({
      state: 'ready',
    });
  });
});

describe('with dishes "En espera" (#1714)', () => {
  it('a held dish is not in the kitchen; the REHACER of a sent one is', () => {
    const lines = [
      lineOf(1, 'Gringa', 6500, { sent_at: at(5) }),
      lineOf(2, 'Taco', 3000, { sent_at: at(5) }),
      lineOf(3, 'Pozole', 9000, { held: true }),
    ];
    expect(tile(orderOf([sent, readyAll, remake], lines))).toEqual(tacoDone);
    // A Rehacer naming the held dish (only a modified tablet sends one) cooks nothing.
    const held = ev('line_remade', 12, { line_id: line(3), station_id: KITCHEN }, WAITER);
    expect(tile(orderOf([sent, readyAll, held], lines))).toEqual({ state: 'ready' });
  });
});

/** Every order of `items` (n! of them; keep n small). */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

describe('two tablets in any order of arrival end the same (#1605)', () => {
  const stages: OrderEvent[][] = [
    [sent, readyAll, servedAll, remake],
    [sent, readyAll, remake, readyOf(remake)],
    [sent, readyAll, servedAll, remake, readyOf(remake), servedOf(remake, [line(1)])],
  ];
  for (const events of stages) {
    it(`${String(events.length)} facts give one tile and one tap whatever their order`, () => {
      const expected = { tile: tile(orderOf(events)), targets: targets(orderOf(events)) };
      for (const order of permutations(events)) {
        expect({ tile: tile(orderOf(order)), targets: targets(orderOf(order)) }).toEqual(expected);
      }
    });
  }
});
