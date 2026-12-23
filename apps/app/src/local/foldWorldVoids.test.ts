import { describe, expect, it } from 'vitest';
import { type Device, World } from './foldWorld.testing';
import { kitchenVoids } from './shiftRules';

/**
 * #1444, #1445: tablets that fold the bills of one table while people send, change and take
 * dishes off. Once every tablet is back, each dish charges what the single-bill rules say of
 * what the people did (`foldOracle.testing.ts`), wherever its copies went, and every tablet holds
 * what the server holds.
 */

function expectSettled(world: World): void {
  const { expected, charged } = world.oracle();
  expect(charged).toEqual(expected);
  for (const view of world.views.values()) {
    for (const [orderId, doc] of world.server) expect(view.get(orderId)).toEqual(doc);
  }
}

/**
 * X opens A (the oldest), Y B, Z C, a minute apart by their clocks plus `skews`; C's dish is
 * `qty` and sent; Y folds C into B (it does not know A), X's tap folds C into A.
 */
async function foldedTwice(qty: number, skews: Partial<Record<Device, number>> = {}) {
  const world = new World(['X', 'Y', 'Z']);
  for (const [device, ms] of Object.entries(skews)) world.skew(device as Device, ms);
  world.open('X', 'A');
  world.open('Y', 'B');
  world.open('Z', 'C');
  if (qty > 1) world.change('Z', 'C', 2, qty);
  world.send('Z', 'C');
  world.push('Z');
  world.push('Y');
  world.pull('Y');
  world.push('X');
  world.pull('X');
  await world.fold('Y'); // C into B
  await world.fold('X', 0); // C into A
  world.push('X');
  return world;
}

// Clocks off by less than the second between the bills, so A stays the oldest and C the newest.
const SKEWS = [{}, { Y: 907 }, { X: 403, Y: -511 }, { Z: -913, X: -217 }];

describe('a dish taken off one copy of a fold is off on every bill (#1444)', () => {
  it.each(SKEWS)('a manager voids the whole copy on B, then B joins A (%o)', async (skews) => {
    const world = await foldedTwice(1, skews);
    world.takeOff('Y', 'B', 2); // the manager's void of C's dish on B (sent)
    world.pull('Y');
    await world.fold('Y'); // B into A
    world.push('Y');
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '1', '0']);
    // The corte counts the take-off once, on B (with the move of C's dish), not on A again.
    const bills = [...world.server.values()];
    expect(kitchenVoids(bills).count).toBe(2);
    // Without B in sight, or on A held for a manager, A's carried void is counted too.
    const a = world.server.get(world.bills.get('A') ?? '');
    if (a === undefined) throw new Error('no bill A');
    expect(kitchenVoids([a]).count).toBe(1);
    const held = { ...a, flags: ['permission_missing' as const] };
    expect(kitchenVoids(bills.map((o) => (o.id === a.id ? held : o))).count).toBe(3);
    // B's copy sent at another instant than A's: two tickets, two dishes, so A's counts too.
    const later = (sent: string) => new Date(Date.parse(sent) + 1_000).toISOString();
    const apart = bills.map((o) =>
      o.id !== world.bills.get('B')
        ? o
        : {
            ...o,
            lines: (o.lines ?? []).map((l) =>
              l.void?.authorized_by != null && l.sent_at != null
                ? { ...l, sent_at: later(l.sent_at) }
                : l,
            ),
          },
    );
    expect(kitchenVoids(apart).count).toBe(3);
    // B's line no fold copy (B's `copy_of` names none): a dish rung there, so A's counts too.
    const plain = bills.map((o) =>
      o.id !== world.bills.get('B')
        ? o
        : {
            ...o,
            events: (o.events ?? []).map((e) =>
              e.kind === 'merged_in' ? { ...e, data: { ...e.data, copy_of: [] } } : e,
            ),
          },
    );
    expect(kitchenVoids(plain).count).toBe(3);
  });

  it('a manager on a fast clock takes it off B after the join by its own clock', async () => {
    // Z's clock 2 min fast: its take-off is stamped after Y's join, within the clock tolerance,
    // so the server's corte (`copy_of.before_join`) counts it before the join, and so does this.
    const world = await foldedTwice(1, { Z: 120_000 });
    world.push('Y');
    world.pull('Z');
    world.takeOff('Z', 'B', 2);
    world.push('Z');
    world.pull('Y');
    await world.fold('Y'); // B into A
    world.push('Y');
    await world.settle();
    expectSettled(world);
    expect(kitchenVoids([...world.server.values()]).count).toBe(2);
  });

  it.each(SKEWS)('a manager takes 1 of 3 off the copy on B, then B joins A (%o)', async (skews) => {
    const world = await foldedTwice(3, skews);
    world.partOff('Y', 'B', 2);
    world.pull('Y');
    await world.fold('Y');
    world.push('Y');
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '1', '2']);
    expect(world.charged()).toEqual([1, 1, 1]);
  });

  it('the tablet that joins B into A has not pulled the copy on A', async () => {
    const world = new World(['X', 'Y', 'Z']);
    world.open('X', 'A');
    world.open('Y', 'B');
    world.open('Z', 'C');
    world.send('Z', 'C');
    world.push('Z');
    world.push('Y');
    world.pull('Y'); // B, C
    world.push('X');
    world.pull('X'); // A, B, C
    await world.fold('Y'); // C into B
    world.push('Y');
    await world.fold('X', 0); // C into A, not pushed yet
    world.pull('Y'); // A without its copy of C's dish
    world.takeOff('Y', 'B', 2); // the manager's void of C's dish on B
    await world.fold('Y'); // B into A
    world.push('Y');
    world.push('X'); // A's copy of C's dish, sent, reaches the server after the join
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '1', '0']);
  });
});

describe('a fold writes no kitchen void nobody allowed (#1444, #1445 item 2)', () => {
  it('the copy of a sent version a manager took off goes over unsent, taken off', async () => {
    const world = new World(['X', 'Y', 'Z']);
    world.open('X', 'A');
    world.open('Z', 'C');
    world.push('X');
    world.push('Z');
    world.pull('Y');
    world.send('Z', 'C'); // V1 sent
    world.change('Y', 'C', 1); // Y, offline: V2
    world.send('Y', 'C'); // and sends it
    world.push('Z');
    world.push('Y');
    world.pull('X');
    world.takeOff('X', 'C', 1); // a manager takes V1 off
    await world.fold('X'); // C into A
    world.push('X');
    const a = world.server.get(world.bills.get('A') ?? '');
    const offCopies = (a?.lines ?? []).filter((line) => line.void != null);
    expect(offCopies.map((line) => [line.sent_at, line.void?.authorized_by])).toEqual([
      [null, null],
    ]);
    await world.settle();
    expectSettled(world);
    expect(world.quantities()).toEqual(['1', '2']);
  });

  it("a joiner that holds the other copy writes the manager's void on it, unsent copy none", async () => {
    const world = await foldedTwice(1);
    world.takeOff('Y', 'B', 2);
    world.pull('Y');
    await world.fold('Y'); // B into A
    const a = world.view('Y').get(world.bills.get('A') ?? '');
    const off = (a?.lines ?? []).filter((line) => line.void != null);
    expect(off.map((line) => [line.sent_at != null, line.void?.reason_code])).toEqual([
      [true, 'wrong_item'],
    ]);
    expect(off[0]?.void?.authorized_by).toBeNull();
  });
});

describe('two tablets that change one unsent dish and each fold it (#1445 item 3)', () => {
  it.each([{}, { Y: -20_011 }, { Z: 30_007 }, { Y: 2_003, Z: -4_001 }])(
    'the change made last by its own clock counts on the bill that stays (%o)',
    async (skews) => {
      const world = new World(['X', 'Y', 'Z']);
      for (const [device, ms] of Object.entries(skews)) world.skew(device as Device, ms);
      world.open('X', 'A');
      world.open('Z', 'C');
      world.push('X');
      world.push('Z');
      world.pull('Y');
      world.pull('Z');
      world.change('Y', 'C', 1, 2); // Y: C's dish to 2
      world.change('Z', 'C', 1, 3); // Z: to 3, later
      await world.fold('Z'); // C into A with 3
      await world.fold('Y'); // C into A with 2, later
      world.push('Z');
      world.push('Y');
      await world.settle();
      expectSettled(world);
      expect(world.charged()).toEqual([1, 1]);
    },
  );
});
