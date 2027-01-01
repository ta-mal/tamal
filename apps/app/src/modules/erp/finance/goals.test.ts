import { SUMMARY_ES } from './summaryStrings';
import { describe, expect, it } from 'vitest';
import type { SalesGoalWeek } from '@tamal/api-client';
import { compactPesos, dayGoal, goalProgress, isoWeekday, parseWeek, shortfall } from './goals';

describe('compactPesos', () => {
  it('fits a phone column', () => {
    expect([95_000, 613_600, 996_000, 1_613_600].map(compactPesos)).toEqual([
      '$950',
      '$6.1k',
      '$10k',
      '$16k',
    ]);
  });
});

// plain numbers stand for the API's branded centavos
const week = (location_id: string, goals: Record<number, number>): SalesGoalWeek =>
  ({
    location_id,
    goals: Object.entries(goals).map(([weekday, amount]) => ({ weekday: Number(weekday), amount })),
  }) as unknown as SalesGoalWeek;
const centro = week('c', { 1: 100, 2: 200 });
const norte = week('n', { 1: 50 });
const open = new Map<string, readonly number[]>();
// 14 December 2026 is a Monday
const MON = '2026-12-14';
const TUE = '2026-12-15';

describe('isoWeekday', () => {
  it('is 1 on Monday and 7 on Sunday', () => {
    expect([isoWeekday(MON), isoWeekday('2026-12-20')]).toEqual([1, 7]);
  });
});

describe('dayGoal', () => {
  it('of one branch is its goal for that weekday, none when it has none', () => {
    expect(dayGoal(TUE, [centro, norte], open, 'c')).toBe(200);
    expect(dayGoal(TUE, [centro, norte], open, 'n')).toBeNull();
  });
  it('of all branches is the sum when every open branch has one', () => {
    expect(dayGoal(MON, [centro, norte], open, '')).toBe(150);
  });
  it('one branch without a goal that day hides the line in "Todas"', () => {
    expect(dayGoal(TUE, [centro, norte], open, '')).toBeNull();
  });
  it('a branch closed that weekday neither needs a goal nor adds one', () => {
    expect(dayGoal(TUE, [centro, norte], new Map([['n', [2]]]), '')).toBe(200);
    expect(dayGoal(MON, [centro, norte], new Map([['n', [1]]]), '')).toBe(100);
    expect(
      dayGoal(
        MON,
        [centro, norte],
        new Map([
          ['c', [1]],
          ['n', [1]],
        ]),
        '',
      ),
    ).toBeNull();
  });
  it('a closed branch has no goal on its own either', () => {
    expect(dayGoal(MON, [centro], new Map([['c', [1]]]), 'c')).toBeNull();
  });
  it('is none without branches or goals', () => {
    expect(dayGoal(MON, [], open, '')).toBeNull();
    expect(dayGoal(MON, [week('c', {})], open, 'c')).toBeNull();
  });
});

describe('goalProgress', () => {
  it('counts days with a figure and a goal; exactly on the goal is reached', () => {
    expect(
      goalProgress([
        { sales: 100, goal: 100 },
        { sales: 80, goal: 100 },
        { sales: 500, goal: null },
        { sales: null, goal: 100 },
      ]),
    ).toEqual({ reached: 1, days: 2, pct: 90 });
  });
  it('never says 100 % a centavo short', () => {
    expect(goalProgress([{ sales: 99_999, goal: 100_000 }])?.pct).toBe(99);
  });
  it('leaves today out until it reaches its goal; a passed day short still counts', () => {
    const passed = { sales: 50, goal: 100 };
    expect(goalProgress([passed, { sales: 80, goal: 100, today: true }])).toEqual({
      reached: 0,
      days: 1,
      pct: 50,
    });
    expect(goalProgress([passed, { sales: 100, goal: 100, today: true }])).toEqual({
      reached: 1,
      days: 2,
      pct: 75,
    });
    expect(goalProgress([{ sales: 80, goal: 100, today: true }])).toBeNull();
  });
  it('is null when no day counts yet', () => {
    expect(goalProgress([{ sales: null, goal: 100 }])).toBeNull();
  });
});

describe('shortfall', () => {
  it('is to the peso, and a day short never reads $0', () => {
    expect(shortfall(1_499_960, 1_500_000)).toBe(100);
    expect(shortfall(1_326_000, 1_500_000)).toBe(174_000);
    // beside sales that read $83,864
    expect(shortfall(8_386_350 + 20, 9_000_000)).toBe(613_600);
    expect(shortfall(100, 100)).toBe(0);
  });
});

describe('parseWeek', () => {
  it('reads pesos; an empty day has no goal', () => {
    expect(parseWeek(['$15,000', '', '17500.50', ' ', '', '', ''])).toEqual({
      goals: [
        { weekday: 1, amount: 1_500_000 },
        { weekday: 3, amount: 1_750_050 },
      ],
      invalid: [],
    });
  });
  it('rejects zero, a negative and words, by weekday', () => {
    expect(parseWeek(['0', '-5', 'abc', '', '', '', '']).invalid).toEqual([1, 2, 3]);
  });
});

it('a period with no sales never says "0%" of its goal (#2058)', () => {
  expect(SUMMARY_ES.goals.progress(0, 3, 0)).toBe('Llegaste 0 de 3 días');
  expect(SUMMARY_ES.goals.progress(2, 3, 90)).toBe('Llegaste 2 de 3 días · 90% de la meta');
});
