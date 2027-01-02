import { centavos, type ShiftReport } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { tipsOwedLine } from './owed';

/**
 * TM-2298 (proposed, recommended default (blind loop r160)): the close says which tips the drawer
 * still owes each waiter, beside what waiters still have to hand in.
 */
const ANA = '00000000-0000-4000-8000-000000000301';
const LUZ = '00000000-0000-4000-8000-000000000302';
const report = (rows: { staff_id: string; amount: number }[], more: object = {}) =>
  ({
    tips_owed_by_waiter: rows.map((r) => ({ ...r, amount: centavos(r.amount) })),
    tips_owed_to_waiters: centavos(rows.reduce((sum, r) => sum + r.amount, 0)),
    staff_names: { [ANA]: 'Ana', [LUZ]: 'Luz' },
    ...more,
  }) as unknown as Pick<
    ShiftReport,
    'tips_owed_by_waiter' | 'tips_owed_by_waiter_omitted' | 'tips_owed_to_waiters' | 'staff_names'
  >;

describe('the tips the drawer owes, on the close (TM-2298)', () => {
  it('names the one waiter and her amount (round 160)', () => {
    expect(tipsOwedLine(report([{ staff_id: ANA, amount: 2550 }]))).toBe(
      'Debes $25.50 de propinas a Ana.',
    );
  });

  it('names several waiters, each with her amount, and the total', () => {
    expect(
      tipsOwedLine(
        report([
          { staff_id: LUZ, amount: 3683 },
          { staff_id: ANA, amount: 1517 },
        ]),
      ),
    ).toBe('Debes $52.00 de propinas: Luz $36.83, Ana $15.17.');
  });

  it('says nothing when nothing is owed, or on a report from before the rows', () => {
    expect(tipsOwedLine(report([]))).toBeNull();
    const old = { tips_owed_to_waiters: centavos(2550), staff_names: {} };
    expect(tipsOwedLine(old as unknown as Parameters<typeof tipsOwedLine>[0])).toBeNull();
  });

  it('a waiter the report cannot name reads "un mesero"; rows left out are still in the total', () => {
    expect(tipsOwedLine(report([{ staff_id: 'x', amount: 100 }]))).toBe(
      'Debes $1.00 de propinas a un mesero.',
    );
    const many = report([{ staff_id: ANA, amount: 100 }], {
      tips_owed_to_waiters: centavos(350),
      tips_owed_by_waiter_omitted: 2,
    });
    expect(tipsOwedLine(many)).toBe(
      `Debes $3.50 de propinas: Ana $1.00, ${S.pos.cash.resultTipsOwedMore(2)}.`,
    );
  });
});
