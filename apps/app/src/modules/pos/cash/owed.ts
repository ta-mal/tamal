import type { ShiftReport } from '@tamal/api-client';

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
