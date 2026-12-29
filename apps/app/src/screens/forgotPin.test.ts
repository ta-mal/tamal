import { describe, expect, it } from 'vitest';
import { NO_TRIES, type Tries } from '../pin/throttle';
import { forgotPinLine } from './forgotPin';

// #1990 (waiter loop r97): a person who forgot their PIN is told what to do, never which PINs exist.
const after = (wrong: number, waitMs = 0): Tries => ({ ...NO_TRIES, wrong, lastAt: 1, waitMs });

describe('the lock screen says what to do with a forgotten PIN (#1990)', () => {
  it('says nothing before the second wrong PIN', () => {
    expect(forgotPinLine(NO_TRIES, 0)).toBeNull();
    expect(forgotPinLine(after(1), 0)).toBeNull();
  });

  it('from the second wrong PIN on, says to ask a manager', () => {
    for (const wrong of [2, 3, 4]) {
      expect(forgotPinLine(after(wrong), 0)).toBe(
        '¿Olvidaste tu PIN? Pide a un gerente que te asigne uno nuevo.',
      );
    }
  });

  it('during the wait, says how long it is and that a manager can give a new PIN', () => {
    expect(forgotPinLine(after(5, 60_000), 59_000)).toBe(
      'Espera 1 min o pide a un gerente un PIN nuevo.',
    );
    // Each wrong PIN after the fifth doubles the wait: the line names the whole wait, not what is left.
    expect(forgotPinLine(after(6, 120_000), 5_000)).toBe(
      'Espera 2 min o pide a un gerente un PIN nuevo.',
    );
    expect(forgotPinLine(after(9, 900_000), 1_000)).toBe(
      'Espera 15 min o pide a un gerente un PIN nuevo.',
    );
  });

  it('after the wait, with a try left, goes back to the plain line', () => {
    expect(forgotPinLine(after(5, 60_000), 0)).toBe(
      '¿Olvidaste tu PIN? Pide a un gerente que te asigne uno nuevo.',
    );
  });
});
