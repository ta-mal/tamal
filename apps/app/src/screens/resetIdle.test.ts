import { describe, expect, it, vi } from 'vitest';
import { IdleWatch } from './resetIdle';

// #1990: the manager's session on the tablet ends after two minutes with no touch, measured on the
// clock, so a tablet that slept (its timers frozen) ends it as soon as it wakes.
function watch(limit = 120_000) {
  let now = 1_000;
  const onIdle = vi.fn();
  const w = new IdleWatch(limit, () => now, onIdle);
  return {
    w,
    onIdle,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

describe("the manager's idle limit on the tablet (#1990)", () => {
  it('does not end the session before the limit', () => {
    const { w, onIdle, pass } = watch();
    pass(119_999);
    w.check();
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('ends it at the limit, once', () => {
    const { w, onIdle, pass } = watch();
    pass(120_000);
    w.check();
    w.check();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('a touch starts the count again', () => {
    const { w, onIdle, pass } = watch();
    pass(100_000);
    w.touch();
    pass(100_000);
    w.check();
    expect(onIdle).not.toHaveBeenCalled();
    pass(20_000);
    w.check();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('a tablet that slept past the limit ends it at the first check after waking', () => {
    const { w, onIdle, pass } = watch();
    pass(30 * 60_000); // no check ran while asleep
    w.check();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('a touch after it ended does not bring it back', () => {
    const { w, onIdle, pass } = watch();
    pass(120_000);
    w.check();
    w.touch();
    pass(120_000);
    w.check();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });
});
