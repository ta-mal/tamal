import { describe, expect, it } from 'vitest';
import { createPressHold, MAX_HOLD_MS, NO_CLICK_MS } from './pressHold';

/** Timers that run only when the test says how much time went by. */
function fakeTimers() {
  let now = 0;
  let next = 0;
  const due = new Map<number, { at: number; run: () => void }>();
  return {
    set: (run: () => void, ms: number) => {
      next += 1;
      due.set(next, { at: now + ms, run });
      return next;
    },
    clear: (id: unknown) => {
      due.delete(id as number);
    },
    pass: (ms: number) => {
      now += ms;
      for (const [id, timer] of [...due]) {
        if (timer.at <= now) {
          due.delete(id);
          timer.run();
        }
      }
    },
  };
}

function setup() {
  const target = new EventTarget();
  const timers = fakeTimers();
  const hold = createPressHold(target, timers);
  const fire = (type: string, detail = 1, pointerId = 1) => {
    target.dispatchEvent(Object.assign(new CustomEvent(type, { detail }), { pointerId }));
  };
  return { target, timers, hold, fire };
}

describe('press hold (TM-1878)', () => {
  it('runs at once when nothing is pressed', () => {
    const { hold } = setup();
    const ran: string[] = [];
    hold.after(() => ran.push('read'));
    expect(hold.pressed()).toBe(false);
    expect(ran).toEqual(['read']);
  });

  it('holds what lands during a press until its click, then runs it in order', () => {
    const { hold, fire } = setup();
    const ran: string[] = [];
    fire('pointerdown');
    hold.after(() => ran.push('line'));
    hold.after(() => ran.push('notice'));
    expect(hold.pressed()).toBe(true);
    fire('pointerup');
    // The release alone does not end it: the click is still to be aimed.
    expect(ran).toEqual([]);
    fire('click');
    expect(hold.pressed()).toBe(false);
    expect(ran).toEqual(['line', 'notice']);
  });

  it('a click with no press behind it (Enter, element.click()) does not end the press', () => {
    const { hold, fire } = setup();
    const ran: string[] = [];
    fire('pointerdown');
    hold.after(() => ran.push('read'));
    fire('click', 0);
    expect(hold.pressed()).toBe(true);
    expect(ran).toEqual([]);
  });

  it('a cancelled wait never runs', () => {
    const { hold, fire } = setup();
    const ran: string[] = [];
    fire('pointerdown');
    const cancel = hold.after(() => ran.push('stale read'));
    hold.after(() => ran.push('read'));
    cancel();
    fire('pointerup');
    fire('click');
    expect(ran).toEqual(['read']);
  });

  it('a release with no click ends it a moment later; a scroll taking the pointer ends it at once', () => {
    const { hold, fire, timers } = setup();
    const ran: string[] = [];
    fire('pointerdown');
    hold.after(() => ran.push('after drag'));
    fire('pointerup');
    timers.pass(NO_CLICK_MS - 1);
    expect(ran).toEqual([]);
    timers.pass(1);
    expect(ran).toEqual(['after drag']);
    fire('pointerdown');
    hold.after(() => ran.push('after scroll'));
    fire('pointercancel');
    expect(ran).toEqual(['after drag', 'after scroll']);
  });

  it('a long press never freezes the screen: it lets go after MAX_HOLD_MS', () => {
    const { hold, fire, timers } = setup();
    const ran: string[] = [];
    fire('pointerdown');
    hold.after(() => ran.push('read'));
    timers.pass(MAX_HOLD_MS);
    expect(hold.pressed()).toBe(false);
    expect(ran).toEqual(['read']);
    // Still held down: what lands now shows at once.
    hold.after(() => ran.push('next read'));
    expect(ran).toEqual(['read', 'next read']);
  });

  it('a new press right after a release with no click is held as a press of its own', () => {
    const { hold, fire, timers } = setup();
    const ran: string[] = [];
    fire('pointerdown');
    fire('pointerup');
    timers.pass(NO_CLICK_MS - 100);
    fire('pointerdown');
    hold.after(() => ran.push('read'));
    timers.pass(NO_CLICK_MS);
    expect(hold.pressed()).toBe(true);
    expect(ran).toEqual([]);
    fire('pointerup');
    fire('click');
    expect(ran).toEqual(['read']);
  });

  it('with two fingers down, it ends when the last one is lifted', () => {
    const { hold, fire, timers } = setup();
    const ran: string[] = [];
    fire('pointerdown', 1, 1);
    fire('pointerdown', 1, 2);
    hold.after(() => ran.push('read'));
    fire('pointerup', 1, 1);
    fire('click', 1, 1);
    timers.pass(NO_CLICK_MS);
    expect(hold.pressed()).toBe(true);
    expect(ran).toEqual([]);
    fire('pointerup', 1, 2);
    fire('click', 1, 2);
    expect(ran).toEqual(['read']);
  });

  it('the window losing focus (another app) ends it', () => {
    const { hold, fire } = setup();
    const ran: string[] = [];
    fire('pointerdown');
    hold.after(() => ran.push('read'));
    fire('blur');
    expect(hold.pressed()).toBe(false);
    expect(ran).toEqual(['read']);
  });
});
