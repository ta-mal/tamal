import { describe, expect, it } from 'vitest';
import { compareMoney, comparePoints, periodRange, previousRange } from './summary';

// 2026-12-19 is a Saturday.
const SAT = new Date(2026, 11, 19, 15, 30);
const MON = new Date(2026, 11, 14, 9, 0);
const SUN = new Date(2026, 11, 20, 22, 0);

describe('periodRange', () => {
  it('day is today', () => {
    expect(periodRange('day', SAT)).toEqual({ start: '2026-12-19', end: '2026-12-19' });
  });
  it('week is Monday to today', () => {
    expect(periodRange('week', SAT)).toEqual({ start: '2026-12-14', end: '2026-12-19' });
    expect(periodRange('week', MON)).toEqual({ start: '2026-12-14', end: '2026-12-14' });
    expect(periodRange('week', SUN)).toEqual({ start: '2026-12-14', end: '2026-12-20' });
  });
  it('month is the 1st to today', () => {
    expect(periodRange('month', SAT)).toEqual({ start: '2026-12-01', end: '2026-12-19' });
  });
  it('week crossing a month still starts on Monday', () => {
    expect(periodRange('week', new Date(2026, 11, 2))).toEqual({
      start: '2026-11-30',
      end: '2026-12-02',
    });
  });
});

describe('previousRange', () => {
  it('is the same number of days just before', () => {
    expect(previousRange({ start: '2026-12-14', end: '2026-12-19' })).toEqual({
      start: '2026-12-08',
      end: '2026-12-13',
    });
    expect(previousRange({ start: '2026-12-19', end: '2026-12-19' })).toEqual({
      start: '2026-12-18',
      end: '2026-12-18',
    });
    expect(previousRange({ start: '2026-12-01', end: '2026-12-19' })).toEqual({
      start: '2026-11-12',
      end: '2026-11-30',
    });
  });
});

describe('compareMoney', () => {
  it('income that grew is good, with a plus sign and an up arrow', () => {
    expect(compareMoney(5_065_000, 4_165_000, 'income')).toEqual({
      direction: 'up',
      tone: 'good',
      sign: '+',
      amount: 900_000,
    });
  });
  it('income that fell asks for a look, never loss red', () => {
    expect(compareMoney(4_000_000, 5_000_000, 'income')).toEqual({
      direction: 'down',
      tone: 'watch',
      sign: '−',
      amount: 1_000_000,
    });
  });
  it('a cost that went up asks for a look; one that went down is good', () => {
    expect(compareMoney(5_593_000, 5_295_000, 'cost').tone).toBe('watch');
    expect(compareMoney(5_000_000, 5_295_000, 'cost').tone).toBe('good');
    expect(compareMoney(5_000_000, 5_295_000, 'cost').direction).toBe('down');
  });
  it('no change is neutral with no sign', () => {
    expect(compareMoney(100, 100, 'income')).toEqual({
      direction: 'same',
      tone: 'neutral',
      sign: '',
      amount: 0,
    });
  });
  it('a loss that shrank is up', () => {
    expect(compareMoney(-1_000, -5_000, 'income')).toMatchObject({
      direction: 'up',
      amount: 4_000,
    });
  });
  it('no previous figure is neutral', () => {
    expect(compareMoney(100, null, 'income').tone).toBe('neutral');
  });
});

describe('comparePoints', () => {
  it('margin up is good, in points with one decimal', () => {
    expect(comparePoints('70.0', '69.1')).toEqual({
      direction: 'up',
      tone: 'good',
      sign: '+',
      points: '0.9',
    });
  });
  it('margin down asks for a look', () => {
    expect(comparePoints('66', '67')).toMatchObject({
      direction: 'down',
      tone: 'watch',
      points: '1.0',
    });
  });
  it('missing values compare to nothing', () => {
    expect(comparePoints(null, '67').tone).toBe('neutral');
    expect(comparePoints('70', null).tone).toBe('neutral');
  });
});
