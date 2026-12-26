import type { Order, OrderLine, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { racedTakeOffs } from './foldCopies';
import { World } from './foldWorld.testing';
import { rescueOne } from './foldRescue';
import { kitchenVoids } from './corteVoids';

/**
 * #1447 (proposed, recommended default): a take-off that raced a fold. A manager takes C's dish
 * off on one tablet while another tablet, which still saw it live, folds C into A. When the
 * take-off is the earlier void it stands on C, and the tablet that rang the dish carries it on to
 * A's copy once it sees C folded away: the dish is off on every bill, and since #1539 item 8 the
 * corte counts the take-off on C once (the carry is tied to it). A take-off the fold came before is lost: the dish
 * stays on A.
 */

/** `judged`: every dish is judged (the oracle leaves out the rest of a partial void it reads as a
 * change of a sent dish, so that case checks the quantities). */
function expectSettled(world: World, judged = true): void {
  const { expected, charged } = world.oracle();
  if (judged) expect(expected.every((each) => each !== null)).toBe(true);
  expect(charged).toEqual(expected);
  for (const view of world.views.values()) {
    for (const [orderId, doc] of world.server) expect(view.get(orderId)).toEqual(doc);
  }
}

/** X opens A, Z opens C with its dish (`qty`, sent or not); every tablet holds both bills. */
function twoBills(qty: number, send = true): World {
  const world = new World(['X', 'Y', 'Z']);
  world.open('X', 'A');
  world.open('Z', 'C');
  if (qty > 1) world.change('Z', 'C', 1, qty);
  if (send) world.send('Z', 'C');
  for (const device of ['X', 'Z'] as const) world.push(device);
  for (const device of ['X', 'Y', 'Z'] as const) world.pull(device);
  return world;
}

const C_DISH = 1;

describe('a take-off that raced a fold is carried on (#1447)', () => {
  it('a manager takes the sent dish off C while X folds C into A', async () => {
    const world = twoBills(1);
    world.takeOff('Y', 'C', C_DISH); // with a manager's PIN, before the fold by the clocks
    await world.fold('X'); // X still sees the dish live on C
    world.push('Y');
    world.push('X');
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '0']);
    // #1539 item 8: the take-off on C counts; its carry on A is tied to it and counted once.
    expect(kitchenVoids([...world.server.values()]).count).toBe(1);
  });

  it('only the tablet that rang the dish carries the take-off on', async () => {
    const world = twoBills(1);
    world.takeOff('Y', 'C', C_DISH);
    await world.fold('X');
    world.push('Y');
    world.push('X');
    for (const device of ['X', 'Y', 'Z'] as const) world.pull(device);
    const c = world.server.get(world.bills.get('C') ?? '');
    if (c === undefined) throw new Error('no bill C');
    expect(await rescueOne(world.read('Y'), c, world.actor('Y'))).toBeNull();
    expect(await rescueOne(world.read('X'), c, world.actor('X'))).toBeNull();
    const carried = await rescueOne(world.read('Z'), c, world.actor('Z'));
    const marks = (carried?.target.events ?? []).filter((e) => e.kind === 'merged_in');
    expect(marks.at(-1)?.data).toMatchObject({ line_count: 0, carried_take_offs: 1 });
    // Once carried, nothing more to carry.
    if (carried === null) throw new Error('nothing carried');
    world.write('Z', carried.source);
    world.write('Z', carried.target);
    expect(await rescueOne(world.read('Z'), carried.source, world.actor('Z'))).toBeNull();
  });

  /** The server's C and A once Y's take-off raced X's fold, with A's live copy of C's dish. */
  async function raced(): Promise<{ c: Order; a: Order; copy: OrderLine; z: string }> {
    const world = twoBills(1);
    world.takeOff('Y', 'C', C_DISH);
    await world.fold('X');
    world.push('Y');
    world.push('X');
    const c = world.server.get(world.bills.get('C') ?? '');
    const a = world.server.get(world.bills.get('A') ?? '');
    if (c === undefined || a === undefined) throw new Error('no bills');
    const dish = world.dishes[C_DISH];
    const copy = (a.lines ?? []).find((line) => line.menu_item_id === dish && line.void == null);
    if (copy === undefined) throw new Error('no copy on A');
    return { c, a, copy, z: world.actor('Z').deviceId };
  }

  const paidOn = (checkId: string): Payment => ({ check_id: checkId }) as Payment;

  it('leaves the copy on a check that took a payment', async () => {
    const { c, a, copy, z } = await raced();
    expect(racedTakeOffs(c, a, z).size).toBe(1);
    expect(racedTakeOffs(c, { ...a, payments: [paidOn(copy.check_id)] }, z).size).toBe(0);
  });

  // #1539 item 9 (proposed, recommended default): a dish every check of the split shares is on
  // a paid check when any check of the bill took a payment, as on the server.
  it('leaves a copy every check shares when another check took a payment', async () => {
    const { c, a, copy, z } = await raced();
    const other = 'b0000000-0000-4000-8000-000000000002';
    const paid = { ...a, payments: [paidOn(other)] };
    expect(racedTakeOffs(c, paid, z).size).toBe(1);
    expect(racedTakeOffs(c, { ...paid, split_mode: 'equal' }, z).size).toBe(0);
    expect(racedTakeOffs(c, { ...paid, split_mode: 'by_seat' }, z).size).toBe(0);
    const seated = (a.lines ?? []).map((x) => (x.id === copy.id ? { ...x, seat: 1 } : x));
    const bySeat: Order = { ...paid, split_mode: 'by_seat', lines: seated };
    expect(racedTakeOffs(c, bySeat, z).size).toBe(1);
  });

  // #1539 items 4 and 7 (proposed, recommended default): a take-off that stands on C came first,
  // by its stamp or by the server's receipt (it stored the take-off before the fold, and the
  // fold's move was put back). A fast clock may stamp it minutes after the fold: still carried,
  // and the server judges it by its receipts.
  it('carries a take-off standing on C though a fast clock stamped it after the fold', async () => {
    const { c, a, z } = await raced();
    const fold = (c.events ?? []).find((e) => e.kind === 'merged_out');
    if (fold === undefined) throw new Error('no fold');
    const late = new Date(Date.parse(fold.at) + 400_000).toISOString();
    const lines = (c.lines ?? []).map((x) =>
      x.void != null && x.void.reason_code !== 'merged'
        ? { ...x, void: { ...x.void, at: late } }
        : x,
    );
    expect(racedTakeOffs({ ...c, lines }, a, z).size).toBe(1);
  });

  it('a manager takes 1 of 3 off C while X folds C into A: the other 2 count, once', async () => {
    const world = twoBills(3);
    world.partOff('Y', 'C', C_DISH);
    await world.fold('X');
    world.push('X');
    world.push('Y');
    await world.settle();
    expectSettled(world, false);
    expect(world.quantities()).toEqual(['1', '2']);
    expect(world.charged()).toEqual([1, 1]);
  });

  it('a waiter takes the unsent dish off C while X folds C into A', async () => {
    const world = twoBills(1, false);
    world.takeOff('Y', 'C', C_DISH);
    await world.fold('X');
    world.push('X');
    world.push('Y');
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '0']);
  });

  // #1539 item 6b (proposed, recommended default): a second fold of C into A by a tablet that had
  // not seen the first, carrying the take-off, writes marks with ids of their own, so the server
  // stores them beside the first fold's and takes the carry from the tablet that rang the dish.
  // This world's server checks no permissions: that the carry is taken with no PIN is
  // `test_merge_fold_copies_1445.py` (`test_a_second_fold_by_the_tablet_that_rang_the_dish_...`).
  it('a second fold of C into A that carries the take-off keeps marks of its own', async () => {
    const world = twoBills(1);
    world.takeOff('Z', 'C', C_DISH); // the manager's PIN on the tablet that rang the dish
    await world.fold('X'); // X still sees the dish live on C
    world.push('X');
    await world.fold('Z'); // Z never saw X's fold
    world.push('Z');
    const a = world.server.get(world.bills.get('A') ?? '');
    const c = world.server.get(world.bills.get('C') ?? '');
    const marks = (order: Order | undefined, kind: string) =>
      new Set((order?.events ?? []).filter((e) => e.kind === kind).map((e) => e.id)).size;
    expect(marks(a, 'merged_in')).toBe(2);
    expect(marks(c, 'merged_out')).toBe(2);
    expect(marks(c, 'cancelled')).toBe(1);
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '0']);
    expect(kitchenVoids([...world.server.values()]).count).toBe(1);
  });

  it('a take-off the fold came before is lost: the dish stays on A', async () => {
    const world = twoBills(1);
    await world.fold('X');
    world.takeOff('Y', 'C', C_DISH); // Y had not pulled the fold
    world.push('X');
    world.push('Y');
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '1']);
  });
});
