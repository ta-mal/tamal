import { describe, expect, it } from 'vitest';
import { type Device, World } from './foldWorld.testing';

/**
 * #1440: two or three tablets fold the bills of one table, each with what it pulled, in any
 * order of pushes and pulls; once every tablet is back, each dish is charged exactly once on the
 * bill that stays, and every tablet holds what the server holds.
 */

function expectOnce(world: World): void {
  expect(world.charged()).toEqual(world.dishes.map(() => 1));
  for (const view of world.views.values()) {
    for (const [orderId, doc] of world.server) expect(view.get(orderId)).toEqual(doc);
  }
}

/** X opens A (the oldest), Y B, Z C; Y holds B and C, X holds all three, Y has not seen A. */
function threeBills(): World {
  const world = new World(['X', 'Y', 'Z']);
  world.open('X', 'A');
  world.open('Y', 'B');
  world.open('Z', 'C');
  world.push('Z');
  world.push('Y');
  world.pull('Y');
  world.push('X');
  world.pull('X');
  return world;
}

describe('two folds of one bill (#1440)', () => {
  it('case 1: the copy on B was changed before B joins A', async () => {
    const world = threeBills();
    await world.fold('Y'); // C into B (Y does not know A)
    world.change('Y', 'B', 2); // C's dish, now on B, one more
    world.push('Y');
    await world.fold('X', 0); // X's tap: C into A (X has not pulled Y's fold)
    world.push('X');
    await world.settle();
    expectOnce(world);
  });

  it("case 2: the tap's copy reached A through another fold (C into A' into A)", async () => {
    const world = new World(['W', 'X', 'Y', 'Z']);
    world.open('W', 'A');
    world.open('X', "A'");
    world.open('Y', 'B');
    world.open('Z', 'C');
    world.push('Z');
    world.push('Y');
    world.pull('Y'); // B, C
    world.push('X');
    world.pull('X'); // A', B, C
    await world.fold('Y'); // C into B
    await world.fold('X', 0); // C into A' (X's plan: C and B, newest first)
    world.push('Y');
    world.push('X');
    await world.settle();
    expectOnce(world);
  });

  it('case 3: the tablet that joins A and B has not pulled the copy on A', async () => {
    const world = threeBills();
    await world.fold('Y'); // C into B
    world.push('Y');
    await world.fold('X', 0); // C into A, not pushed yet
    world.pull('Y');
    await world.fold('Y'); // B into A, without X's copy
    world.push('Y');
    world.push('X');
    await world.settle();
    expectOnce(world);
  });

  it('case 4: a dish changed on a bill while another tablet folds that bill', async () => {
    const world = new World(['Y', 'Z']);
    world.open('Y', 'A');
    world.open('Z', 'C');
    world.push('Y');
    world.push('Z');
    world.pull('Y');
    world.change('Z', 'C', 1); // Z changes its dish on C
    await world.fold('Y'); // Y folds C into A without the change
    world.push('Y');
    world.push('Z');
    await world.settle();
    expectOnce(world);
  });

  it.each([
    ['X', 'Y'],
    ['Y', 'X'],
  ] as const)(
    'a change on a copy two tablets folded counts whichever push the server gets first (%s first)',
    async (first, second) => {
      const world = new World(['X', 'Y', 'Z']);
      world.open('X', 'A');
      world.open('Z', 'C');
      world.push('X');
      world.push('Z');
      world.pull('X');
      world.pull('Y');
      world.skew('Y', 60_000); // Y's clock runs a minute ahead
      await world.fold('Y'); // C into A
      await world.fold('X'); // C into A, the same copy
      world.change('X', 'A', 1); // one more of C's dish, on X's copy
      world.push(first);
      world.push(second);
      await world.settle();
      expectOnce(world);
      expect(world.quantities()).toEqual(['1', '2']);
    },
  );

  it.each([
    ['Y', 'Z'],
    ['Z', 'Y'],
  ] as const)(
    'the newest version of a dish counts though a tablet folded an older one later (%s first)',
    async (first, second) => {
      const world = new World(['X', 'Y', 'Z']);
      world.open('X', 'A');
      world.open('Z', 'C');
      world.push('X');
      world.push('Z');
      world.pull('Z');
      world.change('Z', 'C', 1); // C's dish: 2
      world.push('Z');
      world.pull('Y');
      world.change('Z', 'C', 1); // C's dish: 3, Y has not seen it
      await world.fold('Z'); // C into A with 3
      await world.fold('Y'); // C into A with 2, later
      world.push(first);
      world.push(second);
      await world.settle();
      expectOnce(world);
      expect(world.quantities()).toEqual(['1', '3']);
    },
  );

  it('any order of folds, changes, rescues, pushes and pulls charges each dish once', async () => {
    const devices: Device[] = ['X', 'Y', 'Z'];
    const ops = ['push', 'pull', 'rescue', 'fold', 'change'] as const;
    // A fixed seed (mulberry32): the same 400 runs every time; a failure names its run.
    let seed = 1440;
    const next = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) % 1_000_000) % n;
    };
    for (let run = 0; run < 400; run += 1) {
      const world = new World(devices);
      // Each tablet's clock up to a minute off the others (the oldest bill may change with it).
      for (const device of devices) world.skew(device, (next(5) - 2) * 30_000);
      world.open('X', 'A');
      world.open('Y', 'B');
      world.open('Z', 'C');
      const steps: string[] = [];
      for (let count = 3 + next(12); count > 0; count -= 1) {
        const op = ops[next(ops.length)];
        const device = devices[next(devices.length)] ?? 'X';
        const bill = ['A', 'B', 'C'][next(3)] ?? 'A';
        const pick = next(3);
        steps.push(`${op}:${device}:${bill}:${pick}`);
        if (op === 'push') world.push(device);
        else if (op === 'pull') world.pull(device);
        else if (op === 'rescue') await world.rescue(device);
        else if (op === 'fold') await world.fold(device, pick);
        else world.change(device, bill, pick);
      }
      await world.settle();
      expect({ run, steps, charged: world.charged() }).toEqual({ run, steps, charged: [1, 1, 1] });
      expectOnce(world);
    }
  });

  it('#1444, #1445: with sends and take-offs too, each dish charges what the people did', async () => {
    const devices: Device[] = ['X', 'Y', 'Z'];
    const ops = ['push', 'pull', 'rescue', 'fold', 'change', 'send', 'takeOff', 'partOff'] as const;
    // A fixed seed (mulberry32): the same runs every time; a failure names its run and steps.
    let seed = 1444;
    const next = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) % 1_000_000) % n;
    };
    let judged = 0;
    for (let run = 0; run < 600; run += 1) {
      const world = new World(devices);
      // Clocks up to a minute off, a few ms apart per tablet so no two versions are born at once.
      devices.forEach((device, n) => {
        world.skew(device, (next(5) - 2) * 30_000 + n * 7);
      });
      world.open('X', 'A');
      world.open('Y', 'B');
      world.open('Z', 'C');
      // Half the runs start with C's dish changed and sent, so take-offs meet folded sent dishes.
      if (next(2) === 0) {
        world.change('Z', 'C', 2, 3);
        world.send('Z', 'C');
      }
      const steps: string[] = [];
      for (let count = 3 + next(16); count > 0; count -= 1) {
        const op = ops[next(ops.length)] ?? 'push';
        const device = devices[next(devices.length)] ?? 'X';
        const bill = ['A', 'B', 'C'][next(3)] ?? 'A';
        const pick = next(3);
        steps.push(`${op}:${device}:${bill}:${pick}`);
        if (op === 'push') world.push(device);
        else if (op === 'pull') world.pull(device);
        else if (op === 'rescue') await world.rescue(device);
        else if (op === 'fold') await world.fold(device, pick);
        else if (op === 'send') world.send(device, bill);
        else if (op === 'takeOff') world.takeOff(device, bill, pick);
        else if (op === 'partOff') world.partOff(device, bill, pick);
        else world.change(device, bill, pick);
      }
      await world.settle();
      const { expected, charged } = world.oracle();
      judged += expected.filter((each) => each !== null).length;
      // Never charged twice where nothing conflicts, and what the people did.
      expect({ run, steps, charged }).toEqual({ run, steps, charged: expected });
      for (const view of world.views.values()) {
        for (const [orderId, doc] of world.server) expect(view.get(orderId)).toEqual(doc);
      }
    }
    // Most dishes are judged: the ones left out are conflicts on one bill too.
    expect(judged).toBeGreaterThan(600 * 3 * 0.8);
  });
});
