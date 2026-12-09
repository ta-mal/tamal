import { describe, expect, it } from 'vitest';
import { handClock, memoryPrefs } from './fixtures.testing';
import { createPinThrottle, LOCK_AFTER_FAILURES, LONGEST_WAIT_MS, waitAfter } from './throttle';

const MINUTE = 60_000;
const ANA = 'staff-ana';
const BETO = 'staff-beto';
const PIN_A = 'tag-a';

function setup() {
  const prefs = memoryPrefs();
  const mono = handClock(1_000);
  const make = () => createPinThrottle({ prefs, mono: mono.now });
  return { prefs, mono, make };
}

/** `count` wrong PINs in a row, waiting out each wait. */
function fail(
  throttle: ReturnType<typeof createPinThrottle>,
  mono: ReturnType<typeof handClock>,
  count: number,
) {
  for (let i = 0; i < count; i += 1) {
    mono.advance(throttle.waitMs(ANA, PIN_A));
    expect(throttle.begin(ANA, PIN_A)).toBe(true);
  }
}

describe('the waits', () => {
  it('are none for four wrong PINs, a minute at the fifth, and grow to fifteen', () => {
    expect([1, 2, 3, 4].map(waitAfter)).toEqual([0, 0, 0, 0]);
    expect(LOCK_AFTER_FAILURES).toBe(5);
    expect([5, 6, 7, 8, 9, 10, 500].map(waitAfter)).toEqual(
      [1, 2, 5, 10, 15, 15, 15].map((minutes) => minutes * MINUTE),
    );
    expect(LONGEST_WAIT_MS).toBe(15 * MINUTE);
  });
});

describe('guessing a PIN', () => {
  it('five wrong PINs lock that person for a minute', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 4);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(0);
    expect(throttle.failures(ANA, PIN_A)).toBe(4);

    expect(throttle.begin(ANA, PIN_A)).toBe(true);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(MINUTE);
    // While waiting, nothing is checked and nothing is counted.
    expect(throttle.begin(ANA, PIN_A)).toBe(false);
    expect(throttle.failures(ANA, PIN_A)).toBe(5);

    mono.advance(MINUTE - 1);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(1);
    expect(throttle.begin(ANA, PIN_A)).toBe(false);
    mono.advance(1);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(0);
  });

  it('waiting does not start the count again: the next wrong PIN locks at once, for longer', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 5);
    mono.advance(MINUTE);
    expect(throttle.begin(ANA, PIN_A)).toBe(true);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(2 * MINUTE);
    // Not even a day of waiting forgives: only the right PIN does.
    mono.advance(24 * 60 * MINUTE);
    expect(throttle.begin(ANA, PIN_A)).toBe(true);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(5 * MINUTE);
  });

  it('never waits more than fifteen minutes, so a prank cannot lock someone out for a shift', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 40);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(LONGEST_WAIT_MS);
  });

  it('a right PIN forgets the count and says how many wrong ones came before', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 3);
    // The attempt that succeeds was counted before it was checked: it is not a wrong one.
    expect(throttle.begin(ANA, PIN_A)).toBe(true);
    expect(throttle.succeed(ANA)).toBe(3);
    expect(throttle.failures(ANA, PIN_A)).toBe(0);
    expect(throttle.begin(ANA, PIN_A)).toBe(true);
    expect(throttle.succeed(ANA)).toBe(0);
  });

  it('one person waiting does not lock anyone else', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 5);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(MINUTE);
    expect(throttle.waitMs(BETO, 'tag-b')).toBe(0);
    expect(throttle.begin(BETO, 'tag-b')).toBe(true);
    expect(throttle.succeed(BETO)).toBe(0);
  });

  it('a new PIN set by a manager starts from zero: the count was for the old one', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 6);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(2 * MINUTE);
    expect(throttle.waitMs(ANA, 'tag-new')).toBe(0);
    expect(throttle.failures(ANA, 'tag-new')).toBe(0);
    expect(throttle.begin(ANA, 'tag-new')).toBe(true);
    expect(throttle.failures(ANA, 'tag-new')).toBe(1);
  });
});

describe('the tricks', () => {
  it('closing the app does not forget the count or the wait', () => {
    const { mono, make } = setup();
    fail(make(), mono, 5);

    // A new process: the forward-only clock starts from zero again.
    mono.set(0);
    const restarted = make();
    expect(restarted.failures(ANA, PIN_A)).toBe(5);
    expect(restarted.waitMs(ANA, PIN_A)).toBe(MINUTE);
    expect(restarted.begin(ANA, PIN_A)).toBe(false);
  });

  it('killing the app while a PIN is being checked leaves the attempt counted', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 4);
    // The fifth is begun and the app dies before the answer.
    expect(throttle.begin(ANA, PIN_A)).toBe(true);

    mono.set(0);
    const restarted = make();
    expect(restarted.failures(ANA, PIN_A)).toBe(5);
    expect(restarted.waitMs(ANA, PIN_A)).toBe(MINUTE);
  });

  it('a wait survives a restart with what was left of it, give or take the last checkpoint', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 5);
    mono.advance(40_000);
    throttle.checkpoint();

    mono.set(0);
    const restarted = make();
    expect(restarted.waitMs(ANA, PIN_A)).toBe(20_000);
    // Time with the app closed does not count: it starts from the last checkpoint.
    mono.advance(19_999);
    expect(restarted.begin(ANA, PIN_A)).toBe(false);
    mono.advance(1);
    expect(restarted.begin(ANA, PIN_A)).toBe(true);
  });

  it('restarting over and over never shortens a wait below the time really waited', () => {
    const { mono, make } = setup();
    fail(make(), mono, 5);
    for (let restart = 0; restart < 50; restart += 1) {
      mono.set(0);
      const again = make();
      mono.advance(500);
      // Killed before any checkpoint: the half second is lost, to the guesser's cost.
      expect(again.waitMs(ANA, PIN_A)).toBe(MINUTE - 500);
    }
    mono.set(0);
    expect(make().waitMs(ANA, PIN_A)).toBe(MINUTE);
  });

  it('does not read the wall clock at all: setting the tablet a year ahead changes nothing', () => {
    const { prefs, mono } = setup();
    const realNow = Date.now;
    try {
      const throttle = createPinThrottle({ prefs, mono: mono.now });
      fail(throttle, mono, 5);
      Date.now = () => realNow() + 365 * 24 * 60 * MINUTE;
      expect(throttle.waitMs(ANA, PIN_A)).toBe(MINUTE);
      mono.set(0);
      expect(createPinThrottle({ prefs, mono: mono.now }).waitMs(ANA, PIN_A)).toBe(MINUTE);
      Date.now = () => 0;
      expect(createPinThrottle({ prefs, mono: mono.now }).waitMs(ANA, PIN_A)).toBe(MINUTE);
    } finally {
      Date.now = realNow;
    }
    expect(prefs.dump()).not.toMatch(/\d{12,}/); // no instant of the wall clock is stored
  });

  it('a forward-only clock that jumps back gives no credit', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 5);
    mono.set(-1_000_000);
    expect(throttle.waitMs(ANA, PIN_A)).toBe(MINUTE);
  });

  it('a saved wait longer than the count allows is cut to what the count allows', () => {
    const { prefs, mono, make } = setup();
    prefs.set(
      'pinThrottle',
      JSON.stringify({ v: 1, staff: { [ANA]: { t: PIN_A, f: 5, w: 9e12 } } }),
    );
    expect(make().waitMs(ANA, PIN_A)).toBe(MINUTE);
    // A saved count with its wait removed by hand gets the full wait back.
    prefs.set('pinThrottle', JSON.stringify({ v: 1, staff: { [ANA]: { t: PIN_A, f: 7 } } }));
    expect(make().waitMs(ANA, PIN_A)).toBe(5 * MINUTE);
    mono.advance(0);
  });

  it('what it cannot read it ignores, rather than lock a restaurant out', () => {
    const { prefs, make } = setup();
    for (const junk of ['not json', '{"v":2}', '{"v":1,"staff":{"x":{"t":1,"f":"a"}}}', 'null']) {
      prefs.set('pinThrottle', junk);
      expect(make().waitMs('x', PIN_A), junk).toBe(0);
    }
  });
});

describe('what is kept on the device', () => {
  it('is the count and the wait, by staff id: nothing typed, and nothing once it is over', () => {
    const { prefs, mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 2);
    expect(JSON.parse(prefs.get('pinThrottle') ?? '')).toEqual({
      v: 1,
      staff: { [ANA]: { t: PIN_A, f: 2, w: 0 } },
    });
    throttle.succeed(ANA);
    expect(prefs.get('pinThrottle')).toBeNull();
  });

  it('forgets people who are not staff any more', () => {
    const { mono, make } = setup();
    const throttle = make();
    fail(throttle, mono, 2);
    throttle.begin(BETO, 'tag-b');
    throttle.keepOnly([BETO]);
    expect(throttle.failures(ANA, PIN_A)).toBe(0);
    expect(throttle.failures(BETO, 'tag-b')).toBe(1);
  });
});
