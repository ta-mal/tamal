import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_LOCK_MS, createAutoLock, IDLE_LOCK_MS } from './autoLock';
import { handClock } from './fixtures.testing';

const TICK = 5_000;

/** A page as the lock sees it: where taps arrive, whether it is hidden, and two clocks. */
function setup(options: { idleMs?: number; backgroundMs?: number } = {}) {
  const target = new EventTarget();
  const wall = handClock(Date.UTC(2026, 11, 1, 20, 0));
  const mono = handClock(10_000);
  const page = { hidden: false, pinSession: true };
  const lock = vi.fn(() => {
    page.pinSession = false;
  });
  const autoLock = createAutoLock({
    isLockable: () => page.pinSession,
    lock,
    now: wall.now,
    mono: mono.now,
    target,
    isHidden: () => page.hidden,
    ...options,
  });
  const stop = autoLock.start();
  return {
    autoLock,
    lock,
    page,
    wall,
    mono,
    stop,
    /** Real time passing: both clocks, and the timer that looks at them. */
    pass(ms: number) {
      wall.advance(ms);
      mono.advance(ms);
      vi.advanceTimersByTime(ms);
    },
    tap(kind = 'pointerdown') {
      target.dispatchEvent(new Event(kind));
    },
    hide() {
      page.hidden = true;
      target.dispatchEvent(new Event('visibilitychange'));
    },
    show() {
      page.hidden = false;
      target.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a device left alone', () => {
  it('locks after the idle time, and not before', () => {
    const t = setup();
    t.pass(IDLE_LOCK_MS - TICK);
    expect(t.lock).not.toHaveBeenCalled();
    t.pass(TICK);
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });

  it('counts from the last tap or key, whatever it was', () => {
    const t = setup();
    for (const kind of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      t.pass(IDLE_LOCK_MS - TICK);
      t.tap(kind);
    }
    expect(t.lock).not.toHaveBeenCalled();
    t.pass(IDLE_LOCK_MS);
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });

  it('does not lock a session that is not a PIN session', () => {
    const t = setup();
    t.page.pinSession = false;
    t.pass(10 * IDLE_LOCK_MS);
    expect(t.lock).not.toHaveBeenCalled();
    t.stop();
  });

  it('gives a person who just entered the full time, whatever the last one left', () => {
    const t = setup();
    t.page.pinSession = false;
    t.pass(10 * IDLE_LOCK_MS);
    // Someone signs in.
    t.page.pinSession = true;
    t.autoLock.touch();
    t.pass(IDLE_LOCK_MS - TICK);
    expect(t.lock).not.toHaveBeenCalled();
    t.pass(TICK);
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });

  it('takes the time it is given: the constant is one place to change', () => {
    const t = setup({ idleMs: 30_000 });
    t.pass(30_000);
    expect(t.lock).toHaveBeenCalledTimes(1);
    expect(IDLE_LOCK_MS).toBe(3 * 60_000);
    expect(BACKGROUND_LOCK_MS).toBe(60_000);
    t.stop();
  });
});

describe('an app that was out of sight', () => {
  it('locks when it comes back after long', () => {
    const t = setup();
    t.hide();
    t.pass(BACKGROUND_LOCK_MS);
    expect(t.lock).not.toHaveBeenCalled(); // nobody is looking: it locks on the way back
    t.show();
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });

  it('does not lock after a glance at another app', () => {
    const t = setup();
    t.hide();
    t.pass(BACKGROUND_LOCK_MS - 1_000);
    t.show();
    expect(t.lock).not.toHaveBeenCalled();
    t.stop();
  });

  it('a short absence still counts as time nobody touched the device', () => {
    const t = setup();
    t.pass(IDLE_LOCK_MS - 20_000);
    t.hide();
    t.pass(30_000);
    t.show();
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });
});

describe('the clocks', () => {
  it('a tablet that slept (its timers and its forward-only clock stopped) locks on waking', () => {
    const t = setup();
    t.hide();
    // Asleep for an hour: only the wall clock moved.
    t.wall.advance(60 * 60_000);
    t.show();
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });

  it('setting the clock back does not keep a session open', () => {
    const t = setup();
    t.pass(IDLE_LOCK_MS - TICK);
    // Someone moves the tablet's clock a day back, then leaves it.
    t.wall.set(t.wall.now() - 24 * 60 * 60_000);
    t.mono.advance(TICK);
    vi.advanceTimersByTime(TICK);
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });

  it('setting the clock back while out of sight does not either', () => {
    const t = setup();
    t.hide();
    t.mono.advance(BACKGROUND_LOCK_MS);
    t.wall.set(0);
    t.show();
    expect(t.lock).toHaveBeenCalledTimes(1);
    t.stop();
  });
});

describe('stopping', () => {
  it('stops listening and looking', () => {
    const t = setup();
    t.stop();
    t.pass(10 * IDLE_LOCK_MS);
    t.hide();
    t.show();
    expect(t.lock).not.toHaveBeenCalled();
  });
});
