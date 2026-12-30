import { describe, expect, it } from 'vitest';
import {
  DIVIDE_PARTS,
  divideChips,
  type Filled,
  firstShare,
  followStep,
  followTarget,
  livePaid,
  rememberedSplit,
  suggestedParts,
} from './divide';
import { S } from '../../../strings';

describe('Dividir el pago: the first part of an equal division', () => {
  it('offers 2, 3 and 4', () => {
    expect(DIVIDE_PARTS).toEqual([2, 3, 4]);
  });

  it('takes an even share when it divides exactly', () => {
    expect(firstShare(43000, 2)).toBe(21500);
  });

  it('gives the extra centavo to the first part, so the parts sum to the total', () => {
    // $100.00 in 3: 33.34 + 33.33 + 33.33
    expect(firstShare(10000, 3)).toBe(3334);
    // the rest, paid as two more parts, still adds up to the check
    const rest = 10000 - firstShare(10000, 3);
    expect(rest).toBe(6666);
    expect(firstShare(rest, 2) + (rest - firstShare(rest, 2))).toBe(rest);
  });

  it('never exceeds what is due, even for one centavo', () => {
    expect(firstShare(1, 4)).toBe(1);
    expect(firstShare(3, 4)).toBe(1);
  });

  it('is 0 when nothing is due', () => {
    expect(firstShare(0, 3)).toBe(0);
  });
});

/** Pays the check the way the sheet would: each guest the share the sheet offers. */
function payAll(total: number, firstParts: number, guests: number | null = null): number[] {
  const paid = [firstShare(total, firstParts)];
  for (;;) {
    const due = total - paid.reduce((sum, each) => sum + each, 0);
    if (due <= 0) return paid;
    const memory = rememberedSplit({ total, due, paid, guests });
    if (memory === null) throw new Error(`no memory after ${String(paid)}`);
    paid.push(memory.next);
  }
}

describe('Dividir el pago remembers its first divisor (#2206)', () => {
  it('after one of three paid $100.00, two are left at $33.33 each', () => {
    expect(rememberedSplit({ total: 10000, due: 6666, paid: [3334] })).toEqual({
      parts: 3,
      left: 2,
      next: 3333,
      even: true,
    });
  });

  it('the third guest pays the last share, and the three add up to the bill exactly', () => {
    expect(rememberedSplit({ total: 10000, due: 3333, paid: [3334, 3333] })).toEqual({
      parts: 3,
      left: 1,
      next: 3333,
      even: true,
    });
    const paid = payAll(10000, 3);
    expect(paid).toEqual([3334, 3333, 3333]);
    expect(paid.reduce((sum, each) => sum + each, 0)).toBe(10000);
  });

  it('odd centavos: every left-over centavo is charged once, and the shares sum to the bill', () => {
    // $100.02 in 4: 25.01 + 25.01 + 25.00 + 25.00
    const paid = payAll(10002, 4);
    expect(paid).toEqual([2501, 2501, 2500, 2500]);
    expect(paid.reduce((sum, each) => sum + each, 0)).toBe(10002);
    // $10.00 in 3 and $123.47 in 3
    expect(payAll(1000, 3)).toEqual([334, 333, 333]);
    expect(payAll(12347, 3).reduce((sum, each) => sum + each, 0)).toBe(12347);
  });

  it('says "c/u" only when every share left is the same', () => {
    // $100.02 in 4, $25.01 paid: $25.01, $25.00 and $25.00 are left, not 3 x $25.01
    expect(rememberedSplit({ total: 10002, due: 7501, paid: [2501] })).toEqual({
      parts: 4,
      left: 3,
      next: 2501,
      even: false,
    });
    expect(S.pos.pay.divideLeft(3, 4, '$25.01', false)).toBe(
      'Faltan 3 de 4 personas · la siguiente $25.01',
    );
    expect(S.pos.pay.divideLeft(2, 3, '$33.33', true)).toBe('Faltan 2 de 3 personas · $33.33 c/u');
    expect(S.pos.pay.divideLeft(1, 3, '$33.33', true)).toBe('Falta 1 de 3 personas · $33.33');
  });

  it('finds the shares whatever order the payments arrive in (another tablet synced late)', () => {
    // the smaller share came first: the bigger one is still owed, and nothing is lost
    expect(rememberedSplit({ total: 10000, due: 6667, paid: [3333] })).toEqual({
      parts: 3,
      left: 2,
      next: 3334,
      even: false,
    });
  });

  it('a tip on a share never changes it: the payments are read without their tips', () => {
    // the first guest paid $33.34 plus a $5.00 tip: the check still owes $66.66
    const paid = livePaid(
      [
        { check_id: 'c1', amount: 3334, tip: 500, reversal: null },
        { check_id: 'c2', amount: 9999 },
      ],
      'c1',
    );
    expect(paid).toEqual([3334]);
    expect(rememberedSplit({ total: 10000, due: 6666, paid })?.next).toBe(3333);
  });

  it('a payment taken back no longer counts as a share', () => {
    const paid = livePaid(
      [
        { check_id: 'c1', amount: 3334, reversal: { at: 'x' } },
        { check_id: 'c1', amount: 3334 },
      ],
      'c1',
    );
    expect(paid).toEqual([3334]);
  });

  it('a partial payment of another amount forgets the split (today’s chips)', () => {
    expect(rememberedSplit({ total: 10000, due: 8000, paid: [2000] })).toBeNull();
    // a share, then an amount typed by hand: the split no longer holds
    expect(rememberedSplit({ total: 10000, due: 2000, paid: [3334, 4666] })).toBeNull();
  });

  it('a bill that grew after the first share forgets the split, never charges an old share', () => {
    // a $45.00 flan added after $33.34 was paid of $100.00
    expect(rememberedSplit({ total: 14500, due: 11166, paid: [3334] })).toBeNull();
  });

  it('a due that does not match the shares left forgets the split', () => {
    expect(rememberedSplit({ total: 10000, due: 6000, paid: [3334] })).toBeNull();
  });

  it('nothing paid, nothing due or nothing owed remembers nothing', () => {
    expect(rememberedSplit({ total: 10000, due: 10000, paid: [] })).toBeNull();
    expect(rememberedSplit({ total: 10000, due: 0, paid: [5000, 5000] })).toBeNull();
    expect(rememberedSplit({ total: 0, due: 0, paid: [] })).toBeNull();
  });

  it('a party the size of the table’s guest count is remembered too', () => {
    // 6 guests, $120.00: $20.00 each
    expect(rememberedSplit({ total: 12000, due: 10000, paid: [2000], guests: 6 })).toEqual({
      parts: 6,
      left: 5,
      next: 2000,
      even: true,
    });
    // with no guest count, 6 is not one of the chips: nothing to remember
    expect(rememberedSplit({ total: 12000, due: 10000, paid: [2000] })).toBeNull();
  });

  it('two divisors that both fit: the guest count decides, else nothing is remembered', () => {
    // $0.03 with $0.01 paid fits "Entre 2" ($0.02 left as one share) and "Entre 3" (two of $0.01)
    expect(rememberedSplit({ total: 3, due: 2, paid: [1] })).toBeNull();
    expect(rememberedSplit({ total: 3, due: 2, paid: [1], guests: 3 })).toEqual({
      parts: 3,
      left: 2,
      next: 1,
      even: true,
    });
  });
});

describe('the amount follows what the sheet offers while nobody changed it (#2206)', () => {
  const share = (amount: number) => ({ amount, share: true });
  const due = (amount: number) => ({ amount, share: false });

  it('a dish added mid-split: the share stays a part payment, never the whole bill', () => {
    // $33.33 filled in for guest 2; a $45.00 flan arrives, the split no longer holds
    expect(followTarget('33.33', share(3333), 11166)).toBeNull();
  });

  it('a dish added to a bill paid whole: the full due follows the new due', () => {
    expect(followTarget('100.00', due(10000), 14500)).toBe('145.00');
  });

  it('a payment on another tablet: the filled share follows down, never up', () => {
    // guest 2 paid elsewhere: what this sheet offers is now the last share, still $33.33
    expect(followTarget('33.33', share(3333), 3333)).toBeNull();
    // guest 2 paid $40.00 typed elsewhere: no split, the filled share becomes the $26.66 due
    expect(followTarget('33.33', share(3333), 2666)).toBe('26.66');
  });

  it('a late read: the sheet opened on the old due takes the share once the payment shows', () => {
    expect(followTarget('100.00', due(10000), 3333)).toBe('33.33');
  });

  it('a dish added, then another tablet pays: the held share still follows down to the due', () => {
    // $100.00, guest 1 paid $33.34; the sheet filled $33.33 for guest 2
    let amountText = '33.33';
    let filled: Filled | null = share(3333);
    const offer = (target: number, isShare: boolean) => {
      const step = followStep(amountText, filled, target, isShare);
      amountText = step.amountText ?? amountText;
      filled = step.filled;
    };
    offer(11166, false); // a $45.00 flan: the share is held, never the whole $111.66
    expect(amountText).toBe('33.33');
    offer(2166, false); // another tablet took $90.00: $21.66 left, below the share
    expect(amountText).toBe('21.66');
  });

  it('a share that followed down to the due stays a share: a dish added later never grows it', () => {
    // $100.00, guest 1 paid $33.34; the sheet filled $33.33 for guest 2
    let amountText = '33.33';
    let filled: Filled | null = share(3333);
    const offer = (target: number, isShare: boolean) => {
      const step = followStep(amountText, filled, target, isShare);
      amountText = step.amountText ?? amountText;
      filled = step.filled;
    };
    offer(2166, false); // another tablet took $45.00: $21.66 left, below the share
    expect(amountText).toBe('21.66');
    offer(6666, false); // a $45.00 flan: one guest's tap never becomes the whole $66.66
    expect(amountText).toBe('21.66');
    offer(1000, false); // and it still follows down when the due drops below it
    expect(amountText).toBe('10.00');
  });

  it('an amount the cashier typed or chose with a chip is never touched', () => {
    expect(followTarget('22.22', share(3333), 2000)).toBeNull();
    expect(followTarget('', due(10000), 3333)).toBeNull();
    expect(followTarget('50', due(10000), 3333)).toBeNull();
    expect(followTarget('33.33', null, 3333)).toBeNull();
  });
});

describe('the chips and the guest count (#2206)', () => {
  it('adds the guest count to the chips when it is not 2, 3 or 4', () => {
    expect(divideChips(null)).toEqual([2, 3, 4]);
    expect(divideChips(3)).toEqual([2, 3, 4]);
    expect(divideChips(6)).toEqual([2, 3, 4, 6]);
    expect(divideChips(1)).toEqual([2, 3, 4]);
    // a party of 10 or more is split with Dividir cuenta, and "Entre 10" would read as "Entre 1"
    expect(divideChips(12)).toEqual([2, 3, 4]);
  });

  it('marks the guest count before anyone has paid, never after', () => {
    expect(suggestedParts(3, 0)).toBe(3);
    expect(suggestedParts(6, 0)).toBe(6);
    expect(suggestedParts(3, 1)).toBeNull();
    expect(suggestedParts(null, 0)).toBeNull();
    expect(suggestedParts(1, 0)).toBeNull();
    expect(suggestedParts(12, 0)).toBeNull();
  });
});
