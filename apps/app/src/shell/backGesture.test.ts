import { describe, expect, it } from 'vitest';
import { createBackGesture, EXIT_WINDOW_MS, SCREEN, SHEET } from './backGesture';

/** TM-2140: what the system Back does, with the browser's history left out. */
function setup() {
  const log: string[] = [];
  let clock = 1_000;
  const modal = { open: false };
  const gesture = createBackGesture({
    now: () => clock,
    keep: () => log.push('keep'),
    leave: () => log.push('leave'),
    hint: () => log.push('hint'),
    closeModal: () => {
      if (!modal.open) return false;
      modal.open = false;
      log.push('modal closed');
      return true;
    },
  });
  return {
    gesture,
    log,
    modal,
    wait: (ms: number) => {
      clock += ms;
    },
  };
}

describe('the system Back (TM-2140)', () => {
  it('runs what the screen does for its own back button, and stays in the app', () => {
    const { gesture, log } = setup();
    gesture.add(() => log.push('order back'), SCREEN);
    expect(gesture.press()).toBe('answered');
    expect(log).toEqual(['keep', 'order back']);
  });

  it('closes a sheet before the screen under it, even one that asked later', () => {
    const { gesture, log } = setup();
    gesture.add(() => log.push('sheet'), SHEET);
    gesture.add(() => log.push('order'), SCREEN);
    gesture.press();
    expect(log).toEqual(['keep', 'sheet']);
  });

  it('of two sheets, the one opened last closes first', () => {
    const { gesture, log } = setup();
    gesture.add(() => log.push('first'), SHEET);
    gesture.add(() => log.push('second'), SHEET);
    gesture.press();
    expect(log).toEqual(['keep', 'second']);
  });

  it('a modal that never asked to answer Back (Más, Salir) closes before the screen under it', () => {
    const { gesture, log, modal } = setup();
    gesture.add(() => log.push('order'), SCREEN);
    modal.open = true;
    expect(gesture.press()).toBe('answered');
    expect(log).toEqual(['modal closed', 'keep']);
    gesture.press();
    expect(log).toEqual(['modal closed', 'keep', 'keep', 'order']);
  });

  it('on a place with a modal open the first Back closes it and does not hint', () => {
    const { gesture, log, modal } = setup();
    modal.open = true;
    expect(gesture.press()).toBe('answered');
    expect(log).not.toContain('hint');
  });

  it('a sheet that closed answers no more', () => {
    const { gesture, log } = setup();
    const stop = gesture.add(() => log.push('sheet'), SHEET);
    stop();
    expect(gesture.press()).toBe('hinted');
  });

  it('with nothing to answer, the first Back only hints and the second within 2 s leaves', () => {
    const { gesture, log, wait } = setup();
    expect(gesture.press()).toBe('hinted');
    wait(EXIT_WINDOW_MS - 1);
    expect(gesture.press()).toBe('left');
    expect(log).toEqual(['keep', 'hint', 'leave']);
  });

  it('a second Back after the window hints again, it does not leave', () => {
    const { gesture, log, wait } = setup();
    gesture.press();
    wait(EXIT_WINDOW_MS + 1);
    expect(gesture.press()).toBe('hinted');
    expect(log).not.toContain('leave');
  });

  it('a Back that closed something resets the exit window', () => {
    const { gesture, log } = setup();
    gesture.press();
    const stop = gesture.add(() => log.push('sheet'), SHEET);
    gesture.press();
    stop();
    expect(gesture.press()).toBe('hinted');
  });
});
