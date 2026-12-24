/** The pure rules of the sales goals (#1357): a day's goal, how the week goes, what is typed. */
import type { SalesGoalDay, SalesGoalWeek } from '@tamal/api-client';
import { parsePesos } from '../../pos/pay/pesos';

/** Branch id to the ISO weekdays it does not open (`Location.closed_weekdays`). */
export type ClosedDays = ReadonlyMap<string, readonly number[]>;

/** 1 = Monday ... 7 = Sunday, as the contract. */
export const isoWeekday = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

const goalOf = (week: SalesGoalWeek, weekday: number): number | null =>
  week.goals.find((g) => g.weekday === weekday)?.amount ?? null;

/**
 * The goal of one day, in centavos. `place` '' is every branch: the sum of those open that weekday,
 * only when each of them has a goal. A branch closed that weekday has none. `weeks` has one item per
 * branch in scope.
 */
export function dayGoal(
  date: string,
  weeks: readonly SalesGoalWeek[],
  closed: ClosedDays,
  place: string,
): number | null {
  const weekday = isoWeekday(date);
  const asked = weeks.filter(
    (w) =>
      (place === '' || w.location_id === place) && !closed.get(w.location_id)?.includes(weekday),
  );
  let sum = 0;
  for (const week of asked) {
    const goal = goalOf(week, weekday);
    if (goal === null) return null;
    sum += goal;
  }
  return asked.length === 0 ? null : sum;
}

/**
 * "Llegaste 5 de 7 días · 103% de la meta": the days that have a figure (passed or today) and a
 * goal. Today is still open: it counts only once it reached its goal (#1388). The percent is cut, not rounded, so it says 100 only when the goal was reached.
 */
export function goalProgress(
  days: readonly { sales: number | null; goal: number | null; today?: boolean }[],
): { reached: number; days: number; pct: number } | null {
  let reached = 0;
  let count = 0;
  let sales = 0;
  let goals = 0;
  for (const d of days) {
    if (d.sales === null || d.goal === null) continue;
    if (d.today === true && d.sales < d.goal) continue;
    count += 1;
    sales += d.sales;
    goals += d.goal;
    if (d.sales >= d.goal) reached += 1;
  }
  if (count === 0) return null;
  return { reached, days: count, pct: Math.floor((sales * 100) / goals) };
}

/** What a day lacked, to the peso (as centavos) and never under $1; 0 when the goal was reached. */
export const shortfall = (sales: number, goal: number): number =>
  sales >= goal ? 0 : Math.max(100, Math.round((goal - sales) / 100) * 100);

/** A shortfall where a phone's column has no room for it: "$950", "$6.1k", "$16k". */
export function compactPesos(centavos: number): string {
  const pesos = Math.round(centavos / 100);
  if (pesos < 1000) return `$${pesos}`;
  return `$${(pesos / 1000).toFixed(pesos < 9950 ? 1 : 0)}k`;
}

/** The seven fields, Monday first, as the week to save; `invalid` lists the weekdays to fix. */
export function parseWeek(texts: readonly string[]): {
  goals: { weekday: number; amount: SalesGoalDay['amount'] }[];
  invalid: number[];
} {
  const goals: { weekday: number; amount: SalesGoalDay['amount'] }[] = [];
  const invalid: number[] = [];
  texts.forEach((text, i) => {
    if (text.trim() === '') return;
    const amount = parsePesos(text);
    if (amount === null || amount <= 0) invalid.push(i + 1);
    else goals.push({ weekday: i + 1, amount: amount as SalesGoalDay['amount'] });
  });
  return { goals, invalid };
}
