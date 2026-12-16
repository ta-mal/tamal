import { readFileSync } from 'node:fs';
import type { PinVerifier, PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { createAuthority } from './authority';
import { afterWrong, NO_TRIES, type Tries } from './throttle';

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
