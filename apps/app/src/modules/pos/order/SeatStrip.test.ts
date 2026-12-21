import { describe, expect, it } from 'vitest';
import { nextSeat, stripSeats } from './SeatStrip';

describe('stripSeats (#1201)', () => {
  it('shows four seats when nobody said how many people sit there', () => {
    expect(stripSeats({ guests: null, used: [], current: null })).toEqual([1, 2, 3, 4]);
    expect(stripSeats({ guests: null, used: [], current: 2 })).toEqual([1, 2, 3, 4]);
  });

  it('shows one seat per guest said, and any seat in use or chosen past them', () => {
    expect(stripSeats({ guests: 2, used: [], current: null })).toEqual([1, 2]);
    expect(stripSeats({ guests: 6, used: [], current: null })).toEqual([1, 2, 3, 4, 5, 6]);
    expect(stripSeats({ guests: 2, used: [3], current: null })).toEqual([1, 2, 3]);
    expect(stripSeats({ guests: 2, used: [], current: 5 })).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('nextSeat (#1201)', () => {
  it('opens a fifth seat on a strip of four', () => {
    expect(nextSeat({ guests: null, used: [], current: null })).toBe(5);
  });

  it('goes past the guests and the seats already used', () => {
    expect(nextSeat({ guests: 6, used: [2], current: null })).toBe(7);
    expect(nextSeat({ guests: 2, used: [9], current: null })).toBe(10);
  });

  it('goes past the seat chosen', () => {
    expect(nextSeat({ guests: 2, used: [], current: 5 })).toBe(6);
  });
});
