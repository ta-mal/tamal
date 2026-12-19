import { describe, expect, it } from 'vitest';
import {
  compareMoney,
  comparePoints,
  isLoss,
  periodRange,
  previousName,
  previousRange,
} from './summary';

describe('periodRange', () => {
  it('day is the business date', () => {
    expect(periodRange('day', '2026-12-19')).toEqual({ start: '2026-12-19', end: '2026-12-19' });
  });
  it('week is Monday to the business date', () => {
    expect(periodRange('week', '2026-12-19')).toEqual({ start: '2026-12-14', end: '2026-12-19' });
    expect(periodRange('week', '2026-12-14')).toEqual({ start: '2026-12-14', end: '2026-12-14' });
    expect(periodRange('week', '2026-12-20')).toEqual({ start: '2026-12-14', end: '2026-12-20' });
  });
  it('month is the 1st to the business date', () => {
    expect(periodRange('month', '2026-12-19')).toEqual({ start: '2026-12-01', end: '2026-12-19' });
  });
  it('a week crossing a month still starts on Monday', () => {
    expect(periodRange('week', '2026-12-02')).toEqual({ start: '2026-11-30', end: '2026-12-02' });
  });
});

// The same table as `apps/api/tests/v1/test_dashboard_rules.py` (PREVIOUS): keep them equal.
const PREVIOUS: [string, string, string, string][] = [
  ['2026-12-19', '2026-12-19', '2026-12-12', '2026-12-12'],
  ['2026-12-01', '2026-12-01', '2026-11-24', '2026-11-24'],
  ['2026-12-14', '2026-12-19', '2026-12-07', '2026-12-12'],
  ['2026-12-14', '2026-12-20', '2026-12-07', '2026-12-13'],
  ['2026-06-01', '2026-06-07', '2026-05-25', '2026-05-31'],
  ['2026-12-01', '2026-12-19', '2026-11-01', '2026-11-19'],
  ['2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30'],
  ['2026-03-01', '2026-03-31', '2026-02-01', '2026-02-28'],
  ['2027-01-01', '2027-01-15', '2026-12-01', '2026-12-15'],
  ['2026-12-02', '2026-12-19', '2026-11-14', '2026-12-01'],
  ['2026-12-14', '2026-12-21', '2026-12-06', '2026-12-13'],
  ['2026-12-15', '2026-12-24', '2026-12-05', '2026-12-14'],
];

describe('previousRange', () => {
  it.each(PREVIOUS)('%s..%s compares to %s..%s', (start, end, pStart, pEnd) => {
    expect(previousRange({ start, end })).toEqual({ start: pStart, end: pEnd });
  });
});

describe('previousName', () => {
  it('names the window the way a person says it', () => {
    expect(previousName({ start: '2026-12-19', end: '2026-12-19' })).toBe('el sábado pasado');
    expect(previousName({ start: '2026-12-14', end: '2026-12-19' })).toBe('la semana pasada');
    expect(previousName({ start: '2026-12-01', end: '2026-12-19' })).toBe('el mes pasado');
    expect(previousName({ start: '2026-12-02', end: '2026-12-19' })).toBe('el periodo anterior');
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
  it('subtracts the values as shown, at one decimal', () => {
    // 70.04 shows 70.0 and 69.96 shows 70.0: no change, not +0.1
    expect(comparePoints('70.04', '69.96').direction).toBe('same');
    expect(comparePoints('70.05', '69.94').points).toBe('0.2');
  });
  it('missing values compare to nothing', () => {
    expect(comparePoints(null, '67').tone).toBe('neutral');
    expect(comparePoints('70', null).tone).toBe('neutral');
  });
});

describe('isLoss', () => {
  it('is a profit below zero', () => {
    expect(isLoss(-1)).toBe(true);
    expect(isLoss(0)).toBe(false);
    expect(isLoss(5_065_000)).toBe(false);
  });
});
