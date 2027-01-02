import { type CashMovement, centavos, type Centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { owedRows, payoutSplit } from './tipPayout';

/**
 * TM-2298 (skeptic review round 1, nit): the corte's `tips_owed_by_waiter` rows sort and cap as
 * the server's `shift_report` does: the biggest first, a tie by staff id, at most `max`.
 */
const c = (n: number): Centavos => centavos(n);

describe('owedRows (TM-2298)', () => {
  it('sorts the biggest first and breaks a tie by staff id', () => {
    const owed = new Map<string, Centavos[]>([
      ['b', [c(1000), c(517)]],
      ['a', [c(1517)]],
      ['c', [c(3683)]],
    ]);
    expect(owedRows(owed, 50)).toEqual({
      rows: [
        { staff_id: 'c', amount: 3683 },
        { staff_id: 'a', amount: 1517 },
        { staff_id: 'b', amount: 1517 },
      ],
      omitted: 0,
    });
  });

  it('keeps the biggest `max` and counts the rest', () => {
    const owed = new Map<string, Centavos[]>(
      Array.from({ length: 52 }, (_, i) => [`w${String(i).padStart(2, '0')}`, [c(100 + i)]]),
    );
    const { rows, omitted } = owedRows(owed, 50);
    expect(rows).toHaveLength(50);
    expect(omitted).toBe(2);
    expect(rows[0]).toEqual({ staff_id: 'w51', amount: 151 });
    expect(rows.map((r) => r.staff_id)).not.toContain('w00');
  });
});

/** A payout with only what `payoutSplit` reads. */
const payout = (id: string, amount: number, covers: string[]): CashMovement =>
  ({ id, kind: 'tip_payout', amount: c(amount), covers_payment_ids: covers }) as CashMovement;

describe('payoutSplit (TM-2298, skeptic review round 3)', () => {
  it('puts outside no more than a short payout paid', () => {
    const split = payoutSplit(
      [payout('m1', 500, ['p1'])],
      new Set<string>(),
      new Map([['p1', 2550n]]),
      new Map([['p1', 'm1']]),
    );
    expect(split).toEqual({ outside: 500, unmatched: 0 });
  });

  it('stops at the money cap instead of throwing', () => {
    const most = Number.MAX_SAFE_INTEGER;
    const split = payoutSplit(
      [payout('m1', most, ['p1']), payout('m2', most, ['p1'])],
      new Set<string>(),
      new Map([['p1', 0n]]),
      new Map<string, string>(),
    );
    expect(split).toEqual({ outside: 0, unmatched: most });
  });
});
