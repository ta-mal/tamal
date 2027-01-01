/**
 * What part of the total each amount is, in whole percents, as the screen says it. Under one
 * percent is "<1%", and the rest never reach 100% beside one of those. Without them the figures
 * add up to 100: the percents that rounding down leaves over go to the largest remainders.
 */
export function shares(amounts: readonly number[]): string[] {
  const total = amounts.reduce((sum, a) => sum + a, 0);
  if (total <= 0) return amounts.map(() => '0%');
  const rows = amounts.map((amount, at) => {
    const left = (amount * 100) % total; // integers: nothing is lost in a float
    return { at, amount, left, percent: (amount * 100 - left) / total };
  });
  const small = rows.filter((r) => r.amount > 0 && r.percent < 1);
  const large = rows.filter((r) => r.percent >= 1);
  const smallSum = small.reduce((sum, r) => sum + r.amount, 0);
  const goal = small.length === 0 ? 100 : Math.min(99, Math.round(100 - (smallSum * 100) / total));
  const over = goal - large.reduce((sum, r) => sum + r.percent, 0);
  const raised = [...large].sort((a, b) => b.left - a.left || a.at - b.at).slice(0, over);
  return rows.map((r) =>
    small.includes(r) ? '<1%' : `${String(r.percent + (raised.includes(r) ? 1 : 0))}%`,
  );
}
