import { readFileSync } from 'node:fs';
import type { ShiftReport } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { corteAccount } from './corte';

/** The server's own reports (`tamal_pos_core.shift_report`), one per odd case of a drawer. */
const { cases } = JSON.parse(
  readFileSync(
    new URL('../../../../../../packages/api-contracts/vectors/shift_report.json', import.meta.url),
    'utf8',
  ),
) as { cases: { name: string; expected: ShiftReport }[] };
/** Past 2^53 a sum of numbers is not exact: the API caps those itself. */
const exact = cases.filter(({ expected: r }) =>
  [r.expected_cash, ...r.by_method.map((m) => m.amount), ...r.cash_movements.map((m) => m.amount)]
    .map(Math.abs)
    .every((n) => n < Number.MAX_SAFE_INTEGER / 4),
);
const report = (name: string): ShiftReport => {
  const found = cases.find((c) => c.name === name);
  if (found === undefined) throw new Error(name);
  return found.expected;
};
const account = (r: ShiftReport) =>
  corteAccount(r, {
    businessName: '',
    location: { name: '', timezone: 'America/Mexico_City', receipt: {} },
    staff: {},
  });
const labels = (name: string) => account(report(name)).lines.map((l) => [l.label, l.amount]);

describe('the account of a corte', () => {
  it('covers nearly every case of the contract', () => {
    expect(cases.length - exact.length).toBeLessThanOrEqual(4);
  });

  it.each(exact)('$name: the lines add up to the expected cash of the API', ({ expected }) => {
    const { lines } = account(expected);
    expect(lines.reduce((sum, l) => sum + l.amount, 0)).toBe(expected.expected_cash);
  });

  it.each(exact)('$name: every movement is listed once', ({ expected }) => {
    const { lines, uncounted } = account(expected);
    const ids = [...lines, ...uncounted].map((l) => l.key);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of expected.cash_movements) expect(ids).toContain(m.id);
  });

  it('only cash older than the receipts by payment, or past the 50 listed, has no detail', () => {
    const without = exact
      .filter(({ expected }) => account(expected).lines.some((l) => l.key === 'rest'))
      .map((c) => c.name);
    expect(without.sort()).toEqual([
      'dish_refunds_at_the_cap',
      'hand_ins_flood',
      'hand_ins_old_receipt_and_a_refund_on_the_register',
      'hand_ins_receipt_for_cash_the_server_cleared',
      'hand_ins_refunded_after_receipt',
      'hand_ins_tips_kept_card_tips_paid',
    ]);
  });

  it('reads float, sales, ins, outs, withdrawals and corrections, in that order', () => {
    const r = report('closed_day');
    const kinds = account(r)
      .lines.map((l) => r.cash_movements.find((m) => m.id === l.key)?.kind ?? l.key)
      .filter((k) => k !== 'tips');
    expect(kinds).toEqual(['float', 'sales', 'cash_in', 'cash_out', 'withdrawal', 'correction']);
  });

  it('says the change given wrong', () => {
    expect(labels('change_fix_cuadra')).toContainEqual(['Cambio corregido', 5000]);
  });

  it('keeps a correction that counts in no drawer out of the sum', () => {
    const { lines, uncounted } = account(report('drawer_tips_payout_corrected'));
    expect(uncounted.map((l) => l.amount).sort((a, b) => a - b)).toEqual([-3000, 5000, 8000]);
    expect(lines.filter((l) => l.label.startsWith('Propinas pagadas')).length).toBe(2);
  });
});
