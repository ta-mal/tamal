import type { CardTerminal } from '../../../local/queries';

/**
 * #1399: the terminals in use on `day` (the order's business date, `YYYY-MM-DD`): started on or
 * before it and not ended before it, in the order given. Dates compare as text, which is their
 * order.
 */
export function terminalsInUse(
  terminals: readonly CardTerminal[],
  day: string,
): readonly CardTerminal[] {
  return terminals.filter((t) => t.starts_on <= day && (t.ends_on == null || t.ends_on >= day));
}
