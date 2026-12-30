import type { CashMovement, ShiftReport } from '@tamal/api-client';
import { paper, reasonLabel, type TicketContext } from '@tamal/tickets';
import { isSafeDrop } from '../../../local/safeDrop';
import { uncountedCorrections } from '../../../local/uncountedCorrections';
import { CORTE_ES as T } from './corteStrings';

export interface CorteLine {
  /** The movement's id, or the name of the sum. */
  key: string;
  label: string;
  /** Its signed effect on the drawer, in centavos. */
  amount: number;
  movement?: CashMovement;
}

const ORDER: readonly CashMovement['kind'][] = [
  'cash_in',
  'cash_out',
  'tip_payout',
  'withdrawal',
  'correction',
];
const LEAVES: readonly CashMovement['kind'][] = ['cash_out', 'tip_payout', 'withdrawal'];

/**
 * The account of a corte, as the server sums it (`tamal_pos_core.shifts.expected_cash_of`): each
 * line is a figure of its report, or the sum of its rows of one kind, and together they are its
 * `expected_cash`. `uncounted` are the
 * movements that are in no drawer.
 *
 * The report lists at most 50 rows of a kind, and has no figure for what a receipt from before
 * v0.93 gave back: that part of `expected_cash` is one line, "Sin detalle", never left out.
 */
export function corteAccount(
  report: ShiftReport,
  context: TicketContext,
): { lines: CorteLine[]; uncounted: CorteLine[] } {
  const cash = report.by_method.find((m) => m.method === 'cash');
  const atTable = report.hand_ins ?? [];
  const sum = <R>(rows: readonly R[], of: (row: R) => number) =>
    rows.reduce((total, row) => total + of(row), 0);

  const skip = uncountedCorrections(report.cash_movements);
  const inNoDrawer = (m: CashMovement) => m.kind === 'write_off' || skip.has(m.id);
  const line = (m: CashMovement): CorteLine => {
    const reason = reasonLabel(context, m.reason_code);
    return {
      key: m.id,
      label: isSafeDrop(m) ? reason : `${paper.shift.movement[m.kind]} · ${reason}`,
      amount: LEAVES.includes(m.kind) ? 0 - m.amount : m.amount,
      movement: m,
    };
  };
  const extra = (key: string, label: string, amount: number): CorteLine[] =>
    amount === 0 ? [] : [{ key, label, amount }];

  const lines: CorteLine[] = [
    { key: 'float', label: T.float, amount: report.opening_float },
    { key: 'sales', label: T.sales, amount: cash?.amount ?? 0 },
    ...extra('tips', T.tips, cash?.tips ?? 0),
    ...extra('atTable', T.atTable, -sum(atTable, (h) => h.amount + h.tips)),
    ...extra('changeFixed', T.changeFixed, report.change_fixed ?? 0),
    ...ORDER.flatMap((kind) =>
      report.cash_movements.filter((m) => m.kind === kind && !inNoDrawer(m)).map(line),
    ),
    ...extra(
      'refunds',
      T.refunds,
      -sum(
        (report.dish_refund_items ?? []).filter((r) => r.method === 'cash'),
        (r) => r.amount + r.tip,
      ),
    ),
    ...extra('reverted', T.reverted, -sum(atTable, (h) => h.reverted ?? 0)),
  ];
  lines.push(...extra('rest', T.rest, report.expected_cash - sum(lines, (l) => l.amount)));
  return { lines, uncounted: report.cash_movements.filter(inNoDrawer).map(line) };
}
