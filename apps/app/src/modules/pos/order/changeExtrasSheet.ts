import type { OrderLine } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import { countOf, type GroupRule, selectionOf } from './modifiers';

/**
 * #1831 (proposed, recommended default "cambiar-extras"): what the "Cambiar extras" sheet of a
 * sent dish needs besides the extras sheet itself. `taken`: the options the sheet has ticked
 * (`optionsOf`, or a `Choice`'s `options`), each with how many times when more than one (#1905).
 */
type Taken = readonly { optionId: string; qty?: number | undefined }[];

/** Each option of the list once, with how many times it is taken in all. */
function timesOf(taken: Taken): Map<string, number> {
  const times = new Map<string, number>();
  for (const { optionId, qty } of taken) {
    times.set(optionId, (times.get(optionId) ?? 0) + (qty ?? 1));
  }
  return times;
}

/** What the dish had: each option once, with how many times it was taken in all. */
function hadOf(line: OrderLine): Map<string, number> {
  return timesOf((line.modifiers ?? []).map((m) => ({ optionId: m.option_id, qty: m.qty })));
}

/** Whether two lists take the same options the same number of times, whatever their order. */
export function sameOptions(a: Taken, b: Taken): boolean {
  const left = timesOf(a);
  const right = timesOf(b);
  return left.size === right.size && [...left].every(([id, n]) => right.get(id) === n);
}

/**
 * How many times the changed dish takes each option of `taken`. An option the sheet left at the
 * count it opened with keeps what the dish had, even a count the sheet cannot show (more than
 * its group's max, or a group of one); one the sheet changed ("2 Pastor", "−") takes the
 * sheet's count (#1905).
 */
function wantedTimes(
  line: OrderLine,
  rules: readonly GroupRule[],
  taken: Taken,
): Map<string, number> {
  const had = hadOf(line);
  const opened = selectionOf(line, rules);
  const shownAtOpen = (optionId: string) => {
    const rule = rules.find((r) => r.options.some((option) => option.id === optionId));
    return rule === undefined ? 0 : countOf(opened, rule, optionId);
  };
  const wanted = new Map<string, number>();
  for (const [optionId, times] of timesOf(taken)) {
    const before = had.get(optionId);
    wanted.set(optionId, before !== undefined && times === shownAtOpen(optionId) ? before : times);
  }
  return wanted;
}

/**
 * What the order hands the store for the change: every option ticked, with its count
 * (`wantedTimes`), plus the options of the dish the sheet cannot show (a group the menu turned
 * off since), which stay as they were.
 */
export function changeOptions(
  line: OrderLine,
  rules: readonly GroupRule[],
  taken: Taken,
): { optionId: string; qty?: number }[] {
  const shown = new Set(rules.flatMap((rule) => rule.options.map((option) => option.id)));
  const withQty = (optionId: string, times: number) =>
    times === 1 ? { optionId } : { optionId, qty: times };
  const ticked = [...wantedTimes(line, rules, taken)].map(([id, n]) => withQty(id, n));
  const kept = [...hadOf(line)].filter(([id]) => !shown.has(id)).map(([id, n]) => withQty(id, n));
  return [...ticked, ...kept];
}

/**
 * How much the bill moves with these options, in centavos (negative: it goes down): an extra
 * the dish had, taken off or taken fewer or more times, at the price it was sold at (as the
 * store keeps it); a new one at the menu's; times the dish's units. A preview: the order's
 * amounts are the store's.
 */
export function extrasDelta(line: OrderLine, rules: readonly GroupRule[], taken: Taken): number {
  const units = /^\d+$/.test(line.qty) ? Number(line.qty) : 1;
  const wanted = wantedTimes(line, rules, taken);
  const had = hadOf(line);
  let delta = 0;
  for (const rule of rules) {
    for (const option of rule.options) {
      const sold = (line.modifiers ?? []).find((m) => m.option_id === option.id);
      const after = wanted.get(option.id) ?? 0;
      const before = had.get(option.id) ?? 0;
      if (sold !== undefined) delta += (after - before) * (sold.price_delta ?? 0);
      else delta += after * (option.price_delta ?? 0);
    }
  }
  return delta * units;
}

/** "+$15.00" or "−$20.00": a change of the bill, with its sign. */
export function signedCentavos(amount: number): string {
  const text = formatCentavos(Math.abs(amount));
  return amount < 0 ? `−${text}` : `+${text}`;
}
