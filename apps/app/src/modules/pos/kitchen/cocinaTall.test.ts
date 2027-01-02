import { describe, expect, it } from 'vitest';
import { isTallTicket } from './cocinaTall';

/**
 * TM-2254 (waiter loop r148, proposed, recommended default): "Listo" sticks to the screen's
 * bottom only on a ticket taller than the room the cook scrolls in; a shorter ticket keeps it
 * under its own last dish.
 */
describe('isTallTicket (TM-2254)', () => {
  it('is false for a ticket shorter than the room it scrolls in', () => {
    expect(isTallTicket(300, 640)).toBe(false);
  });

  it('is false for a ticket exactly as tall as the room (it fits whole)', () => {
    expect(isTallTicket(640, 640)).toBe(false);
  });

  it('is true for a ticket taller than the room', () => {
    expect(isTallTicket(641, 640)).toBe(true);
    expect(isTallTicket(1200, 640)).toBe(true);
  });

  it('is false while nothing is measured yet (no room, no height)', () => {
    expect(isTallTicket(0, 0)).toBe(false);
    expect(isTallTicket(500, 0)).toBe(false);
  });
});
