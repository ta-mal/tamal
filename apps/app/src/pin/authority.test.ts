import { readFileSync } from 'node:fs';
import type { PinVerifier, PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { approverMode, clearPersonTries, createAuthority } from './authority';
import { afterWrong, NO_TRIES, waitLeft, type Tries } from './throttle';

interface Case {
  pin: string;
  verifier_key_b64: string;
  verifier: PinVerifier;
}
const vectors = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/pin.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };
const c = vectors.cases.at(0);
if (c === undefined) throw new Error('No PIN vectors.');
const digits = (pin: string) => Array.from(pin, Number);

const person = (over: Partial<PosStaff>): PosStaff =>
  ({
    id: 'm1',
    display_name: 'Marisol',
    role: 'manager',
    is_active: true,
    pin: c.verifier,
    permissions: ['pos.void'],
    ...over,
  }) as unknown as PosStaff;

/** A counter that keeps the count in memory, as the tablet does on its disk. */
function counter() {
  let tries: Tries = NO_TRIES;
  return {
    get tries() {
      return tries;
    },
    startTry: (_id: string, clock: Parameters<typeof afterWrong>[1]) => {
      tries = afterWrong(tries, clock);
      return Promise.resolve({ blocked: false, tries, saved: true });
    },
    clearTries: () => {
      tries = NO_TRIES;
      return Promise.resolve();
    },
    readTries: () => Promise.resolve(tries),
  };
}

describe('asking a manager PIN (#168)', () => {
  it('lists only active people with a PIN who may void', () => {
    const authority = createAuthority(
      counter(),
      [
        person({ id: 'a' }),
        person({ id: 'b', permissions: [] }),
        person({ id: 'c', is_active: false }),
        person({ id: 'd', pin: null }),
      ],
      c.verifier_key_b64,
    );
    expect(authority.managers.map((p) => p.id)).toEqual(['a']);
  });

  it('lists who may allow a price under the floor by pos.discount, active and with a PIN (#750)', () => {
    const authority = createAuthority(
      counter(),
      [
        person({ id: 'a', permissions: ['pos.void'] }),
        person({ id: 'b', permissions: ['pos.discount'] }),
        person({ id: 'c', permissions: ['pos.discount'], is_active: false }),
        person({ id: 'd', permissions: ['pos.discount'], pin: null }),
      ],
      c.verifier_key_b64,
    );
    expect(authority.priceApprovers.map((p) => p.id)).toEqual(['b']);
  });

  it('lists who may allow a cash movement by pos.cash_movement, active and with a PIN (#1028)', () => {
    const authority = createAuthority(
      counter(),
      [
        person({ id: 'a', permissions: ['pos.void'] }),
        person({ id: 'b', permissions: ['pos.cash_movement'] }),
        person({ id: 'c', permissions: ['pos.cash_movement'], is_active: false }),
        person({ id: 'd', permissions: ['pos.cash_movement'], pin: null }),
      ],
      c.verifier_key_b64,
    );
    expect(authority.cashApprovers.map((p) => p.id)).toEqual(['b']);
  });

  it('lists who may reopen a closed check by pos.reopen, not by pos.void (#727)', () => {
    const authority = createAuthority(
      counter(),
      [
        person({ id: 'a', permissions: ['pos.void'] }),
        person({ id: 'b', permissions: ['pos.reopen'] }),
        person({ id: 'c', permissions: ['pos.reopen'], is_active: false }),
        person({ id: 'd', permissions: ['pos.reopen'], pin: null }),
      ],
      c.verifier_key_b64,
    );
    expect(authority.reopeners.map((p) => p.id)).toEqual(['b']);
    expect(authority.managers.map((p) => p.id)).toEqual(['a']);
  });

  it('gives the proof key for the right PIN and clears the count, zeroing what was typed', async () => {
    const count = counter();
    const authority = createAuthority(count, [person({})], c.verifier_key_b64);
    const typed = digits(c.pin);
    const answer = await authority.ask(person({}), typed);
    expect(answer.kind).toBe('ok');
    expect(typed.every((d) => d === 0)).toBe(true);
    expect(count.tries.wrong).toBe(0);
  });

  it('counts a wrong PIN and says how many tries are left', async () => {
    const count = counter();
    const authority = createAuthority(count, [person({})], c.verifier_key_b64);
    const wrong = digits(c.pin).map((d) => (d + 1) % 10);
    expect(await authority.ask(person({}), wrong)).toEqual({
      kind: 'wrong',
      triesLeft: 4,
      waitMs: 0,
    });
    expect(count.tries.wrong).toBe(1);
  });

  it('tests no PIN while the person is waiting', async () => {
    const authority = createAuthority(
      {
        ...counter(),
        startTry: () => Promise.resolve({ blocked: true, tries: NO_TRIES, saved: true }),
      },
      [person({})],
      c.verifier_key_b64,
    );
    expect((await authority.ask(person({}), digits(c.pin))).kind).toBe('blocked');
  });
});

/** A counter with one count per id, as the tablet keeps them. */
function counts() {
  const by = new Map<string, Tries>();
  const get = (id: string) => by.get(id) ?? NO_TRIES;
  return {
    get,
    startTry: (id: string, clock: Parameters<typeof afterWrong>[1]) => {
      // As `Tablet.startTry`: a person who is waiting is not given a try.
      if (waitLeft(get(id), clock) > 0)
        return Promise.resolve({ blocked: true, tries: get(id), saved: true });
      const next = afterWrong(get(id), clock);
      by.set(id, next);
      return Promise.resolve({ blocked: false, tries: next, saved: true });
    },
    clearTries: (id: string) => {
      by.delete(id);
      return Promise.resolve();
    },
    readTries: (id: string) => Promise.resolve(get(id)),
  };
}

describe('a manager PIN typed in a sheet never counts on their own sign-in (#2190)', () => {
  const wrong = () => digits(c.pin).map((d) => (d + 1) % 10);

  it('counts five wrong PINs on the sheet count and leaves the sign-in count alone', async () => {
    const count = counts();
    const authority = createAuthority(count, [person({})], c.verifier_key_b64);
    for (let i = 0; i < 5; i += 1) await authority.ask(person({}), wrong());
    expect(count.get('m1')).toEqual(NO_TRIES);
    expect(count.get('sheet:m1').wrong).toBe(5);
    expect(await authority.waitOf(person({}))).toBeGreaterThan(0);
    expect((await authority.ask(person({}), digits(c.pin))).kind).toBe('blocked');
  });

  it("a right PIN clears only that person's sheet count, never the guesses made at another", async () => {
    const count = counts();
    const other = person({ id: 'm2', display_name: 'Beto' });
    const authority = createAuthority(count, [person({}), other], c.verifier_key_b64);
    for (let i = 0; i < 3; i += 1) await authority.ask(other, wrong());
    await authority.ask(person({}), wrong());
    await authority.ask(person({}), digits(c.pin));
    expect(count.get('sheet:m1')).toEqual(NO_TRIES);
    expect(count.get('sheet:m2').wrong).toBe(3);
  });

  it('a pad that names nobody skips a person whose sheet count is waiting', async () => {
    const count = counts();
    const authority = createAuthority(count, [person({})], c.verifier_key_b64);
    for (let i = 0; i < 5; i += 1) await authority.ask(person({}), wrong());
    expect((await authority.askAny([person({})], digits(c.pin))).kind).toBe('blocked');
  });

  it('still refuses a person whose own sign-in is waiting', async () => {
    const count = counts();
    const clock = { wall: Date.now(), mono: performance.now(), origin: performance.timeOrigin };
    for (let i = 0; i < 5; i += 1) await count.startTry('m1', clock);
    const authority = createAuthority(count, [person({})], c.verifier_key_b64);
    expect((await authority.ask(person({}), digits(c.pin))).kind).toBe('blocked');
  });

  it('says what one more wrong PIN would cost once the sheets lock has ended', async () => {
    const count = counts();
    const past = { wall: 1_000, mono: 1_000, origin: performance.timeOrigin };
    for (let i = 0; i < 5; i += 1) {
      await count.startTry('any-approver', past);
      await count.startTry('sheet:m1', past);
    }
    const authority = createAuthority(count, [person({})], c.verifier_key_b64);
    expect(await authority.waitOfAny()).toBe(0);
    expect(await authority.waitOf(person({}))).toBe(0);
    expect(await authority.nextWaitOfAny()).toBe(120_000);
    expect(await authority.nextWaitOf(person({}))).toBe(120_000);
  });
});

describe('a new PIN ends both counts of the person (#2190)', () => {
  it('clears the sign-in count and the sheet count', async () => {
    const count = counts();
    const clock = { wall: Date.now(), mono: performance.now(), origin: performance.timeOrigin };
    for (let i = 0; i < 5; i += 1) {
      await count.startTry('m1', clock);
      await count.startTry('sheet:m1', clock);
    }
    await clearPersonTries(count, 'm1');
    expect(count.get('m1')).toEqual(NO_TRIES);
    expect(count.get('sheet:m1')).toEqual(NO_TRIES);
  });
});

describe('a PIN typed with nobody named (#1216)', () => {
  // A second approver whose PIN is not the vector's: any digits are wrong for them.
  const other = person({
    id: 'm2',
    display_name: 'Beto',
    pin: { ...c.verifier, hash_b64: 'AC/nalDGqfcfHBKbUkOhtjN/mnjwa1p+TmGdftIDj+s=' },
  });
  const marisol = person({});
  const wrongDigits = () => digits(c.pin).map((d) => (d + 1) % 10);

  it('names the person whose PIN it is, whoever comes first, and clears the pad count', async () => {
    const count = counter();
    const authority = createAuthority(count, [other, marisol], c.verifier_key_b64);
    const typed = digits(c.pin);
    const answer = await authority.askAny([other, marisol], typed);
    expect(answer.kind).toBe('ok');
    if (answer.kind === 'ok') expect(answer.person.id).toBe('m1');
    expect(typed.every((d) => d === 0)).toBe(true);
    expect(count.tries.wrong).toBe(0);
  });

  it('counts a wrong PIN once on the pad, not once per approver', async () => {
    const seen: string[] = [];
    const count = counter();
    const authority = createAuthority(
      {
        ...count,
        startTry: (id, clock) => {
          seen.push(id);
          return count.startTry(id, clock);
        },
      },
      [other, marisol],
      c.verifier_key_b64,
    );
    expect(await authority.askAny([other, marisol], wrongDigits())).toEqual({
      kind: 'wrong',
      triesLeft: 4,
      waitMs: 0,
    });
    expect(seen).toEqual(['any-approver']);
  });

  it('tests nothing when every approver is waiting, and counts no try', async () => {
    let waiting: Tries = NO_TRIES;
    for (let i = 0; i < 5; i += 1)
      waiting = afterWrong(waiting, {
        wall: Date.now(),
        mono: performance.now(),
        origin: performance.timeOrigin,
      });
    const authority = createAuthority(
      {
        ...counter(),
        readTries: () => Promise.resolve(waiting),
        startTry: () => Promise.reject(new Error('no try may be counted')),
      },
      [other, marisol],
      c.verifier_key_b64,
    );
    const answer = await authority.askAny([other, marisol], digits(c.pin));
    expect(answer.kind).toBe('blocked');
  });

  it('names nobody when two approvers match the PIN', async () => {
    const twin = person({ id: 'm9', display_name: 'Gemela' });
    const authority = createAuthority(counter(), [marisol, twin], c.verifier_key_b64);
    expect(await authority.askAny([marisol, twin], digits(c.pin))).toEqual({ kind: 'cantCheck' });
  });

  it('skips an approver whose PIN this tablet cannot check instead of stopping everyone', async () => {
    const newer = person({
      id: 'm8',
      display_name: 'Nuevo',
      pin: { ...c.verifier, algo: 'a-newer-scheme' } as unknown as PinVerifier,
    });
    const authority = createAuthority(counter(), [newer, marisol], c.verifier_key_b64);
    const answer = await authority.askAny([newer, marisol], digits(c.pin));
    expect(answer.kind).toBe('ok');
    if (answer.kind === 'ok') expect(answer.person.id).toBe('m1');
  });

  it('knows who it can find from the PIN alone: one approver, equal lengths, or a picker', () => {
    const long = person({
      id: 'm3',
      pin: { ...c.verifier, digits: 6 },
    });
    expect(approverMode([marisol])).toBe('one');
    expect(approverMode([marisol, other])).toBe('pin');
    expect(approverMode([marisol, long])).toBe('pick');
  });
});
