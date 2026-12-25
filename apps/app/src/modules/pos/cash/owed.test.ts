import { centavos, type ShiftReport } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { owedOf } from './owed';

const ANA = '00000000-0000-4000-8000-000000000301';
const LUZ = '00000000-0000-4000-8000-000000000302';
const entry = (staff_id: string, amount: number, tips: number, extra = {}) => ({
  staff_id,
  count: 1,
  amount: centavos(amount),
  tips: centavos(tips),
  ...extra,
});
const report = (hand_ins: object[]) =>
  ({ hand_ins, staff_names: { [ANA]: 'Ana', [LUZ]: 'Luz' } }) as unknown as Pick<
    ShiftReport,
    'hand_ins' | 'staff_names'
  >;

describe('what a closed corte still has to receive (#1510)', () => {
  it('says nothing when nobody owes', () => {
    expect(owedOf(report([]))).toBeNull();
    expect(owedOf(report([entry(ANA, 10000, 0, { received: 10000, pending: 0 })]))).toBeNull();
  });

  it('names who owes and the total, from `pending`', () => {
    const owed = owedOf(
      report([entry(ANA, 10000, 0, { pending: 3000 }), entry(LUZ, 5000, 500, { pending: 5500 })]),
    );
    expect(owed).toEqual({ names: 'Ana, Luz', total: 8500 });
  });

  it('works out a report from before `pending`', () => {
    expect(owedOf(report([entry(ANA, 10000, 1000, { received: 4000 })]))).toEqual({
      names: 'Ana',
      total: 7000,
    });
  });
});
