import type { Centavos, ShiftReport } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.cash;

/**
 * TM-2298 (proposed, recommended default (blind loop r160)): the tips a closed corte's drawer still
 * owes waiters, for the line under "Cuadra": "Debes $25.50 de propinas a Ana." for one waiter;
 * "Debes $52.00 de propinas: Luz $36.83, Ana $15.17." for several (the biggest first, as the
 * report lists them; the total is `tips_owed_to_waiters`, so rows past the list still count).
 * Null when nothing is owed, or on a report from before the rows (it cannot name anyone).
 */
export function tipsOwedLine(
  report: Pick<
    ShiftReport,
    'tips_owed_by_waiter' | 'tips_owed_by_waiter_omitted' | 'tips_owed_to_waiters' | 'staff_names'
  >,
): string | null {
  const rows = report.tips_owed_by_waiter ?? [];
  const total = report.tips_owed_to_waiters ?? (0 as Centavos);
  if (rows.length === 0 || total === 0) return null;
  const name = (id: string) => report.staff_names[id] ?? T.resultTipsOwedNobody;
  const more = report.tips_owed_by_waiter_omitted ?? 0;
  const [only] = rows;
  if (rows.length === 1 && more === 0 && only !== undefined) {
    return T.resultTipsOwedOne(formatCentavos(total), name(only.staff_id));
  }
  const each = rows.map((r) => `${name(r.staff_id)} ${formatCentavos(r.amount)}`);
  if (more > 0) each.push(T.resultTipsOwedMore(more));
  return T.resultTipsOwedMany(formatCentavos(total), each.join(', '));
}

/**
 * #1510: the waiters' cash a closed corte still has to receive ("Por entregar"), for the line
 * under "Cuadra": who, and the total. Null when nobody owes anything. A report from before
 * v0.93.0 has no `pending`: it is what she took and the cashier did not receive.
 */
export function owedOf(
  report: Pick<ShiftReport, 'hand_ins' | 'staff_names'>,
): { names: string; total: number } | null {
  const owing = (report.hand_ins ?? [])
    .map((entry) => ({
      name: report.staff_names[entry.staff_id] ?? '?',
      pending: entry.pending ?? Math.max(0, entry.amount + entry.tips - (entry.received ?? 0)),
    }))
    .filter((entry) => entry.pending > 0);
  if (owing.length === 0) return null;
  return {
    names: owing.map((entry) => entry.name).join(', '),
    total: owing.reduce((sum, entry) => sum + entry.pending, 0),
  };
}
