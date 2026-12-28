import type { OrderLine } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import type { GroupRule } from './modifiers';

/**
 * #1831 (proposed, recommended default "cambiar-extras"): what the "Cambiar extras" sheet of a
 * sent dish needs besides the extras sheet itself. `taken`: the options the sheet has ticked
 * (`optionsOf`, or a `Choice`'s `options`).
 */
type Taken = readonly { optionId: string }[];

/** Whether two lists take the same options, whatever their order. */
export function sameOptions(a: Taken, b: Taken): boolean {
  const left = a.map((o) => o.optionId).sort();
  const right = b.map((o) => o.optionId).sort();
  return left.length === right.length && left.every((id, n) => id === right[n]);
}

/**
 * What the order hands the store for the change: every option ticked, an extra the dish already
 * had keeping how many times it was taken, plus the options of the dish the sheet cannot show (a
 * group the menu turned off since), which stay as they were.
 */
export function changeOptions(
  line: OrderLine,
  rules: readonly GroupRule[],
  taken: Taken,
): { optionId: string; qty?: number }[] {
  const had = new Map((line.modifiers ?? []).map((m) => [m.option_id, m.qty ?? 1] as const));
  const shown = new Set(rules.flatMap((rule) => rule.options.map((option) => option.id)));
  const withQty = (optionId: string) => {
    const times = had.get(optionId) ?? 1;
    return times === 1 ? { optionId } : { optionId, qty: times };
  };
  const kept = (line.modifiers ?? [])
    .filter((m) => !shown.has(m.option_id))
    .map((m) => withQty(m.option_id));
  return [...taken.map(({ optionId }) => withQty(optionId)), ...kept];
}

/**
 * How much the bill moves with these options, in centavos (negative: it goes down): an extra
 * taken off at the price it was sold at, a new one at the menu's, times the dish's units. A
 * preview: the order's amounts are the store's.
 */
export function extrasDelta(line: OrderLine, rules: readonly GroupRule[], taken: Taken): number {
  const units = /^\d+$/.test(line.qty) ? Number(line.qty) : 1;
  const ticked = new Set(taken.map((o) => o.optionId));
  let delta = 0;
  for (const rule of rules) {
    for (const option of rule.options) {
      const had = (line.modifiers ?? []).find((m) => m.option_id === option.id);
      if (had !== undefined && !ticked.has(option.id)) {
        delta -= (had.price_delta ?? 0) * (had.qty ?? 1);
      }
      if (had === undefined && ticked.has(option.id)) delta += option.price_delta ?? 0;
    }
  }
  return delta * units;
}

/** "+$15.00" or "−$20.00": a change of the bill, with its sign. */
export function signedCentavos(amount: number): string {
  const text = formatCentavos(Math.abs(amount));
  return amount < 0 ? `−${text}` : `+${text}`;
}
