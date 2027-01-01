import { describe, expect, it } from 'vitest';
import { type CheckDue, type Form, guestShares, readDraft } from './draft';

// #2259 ("propina-total", ERMO 2027-01-01): a tip preset is a percent of the whole bill, minus the
// tips already taken on it; an "Entre N" share keeps its own tip.
const card = (amountText: string, tip: string): Form => ({
  method: 'card',
  amountText,
  tip,
  tipText: '',
  tenderedText: '',
  reference: '',
});

const tipOn = (form: Form, check: CheckDue): number | null => {
  const draft = readDraft(form, check);
  return draft.ok ? draft.input.tip : null;
};

describe('what a tip preset is a percent of (#2259)', () => {
  it('the whole bill paid at once: the percent of the bill, as before', () => {
    expect(tipOn(card('260', '15'), { total: 26000, due: 26000 })).toBe(3900);
  });

  it('after $100 paid in cash with no tip, 15 % on the $160.00 left is $39.00, as the Cuenta says', () => {
    const draft = readDraft(card('160', '15'), { total: 26000, due: 16000, tipped: 0 });
    expect(draft).toMatchObject({ ok: true, input: { amount: 16000, tip: 3900 }, charged: 19900 });
  });

  it('a typed part is tipped on the whole bill too, and the rest then adds nothing twice', () => {
    expect(tipOn(card('100', '15'), { total: 26000, due: 26000 })).toBe(3900);
    expect(tipOn(card('160', '15'), { total: 26000, due: 16000, tipped: 3900 })).toBe(0);
  });

  it('a tip already taken on the bill is taken off: $10.00 tipped, 15 % adds $29.00', () => {
    expect(tipOn(card('160', '15'), { total: 26000, due: 16000, tipped: 1000 })).toBe(2900);
  });

  it('never a negative tip: tips already over the percent give $0.00', () => {
    expect(tipOn(card('160', '10'), { total: 26000, due: 16000, tipped: 3000 })).toBe(0);
    expect(tipOn(card('160', '10'), { total: 26000, due: 16000, tipped: 2600 })).toBe(0);
  });

  it('"Entre N" keeps its per-share tip; the rest of a part payment does not', () => {
    // $260.00 Entre 2: each $130.00 share tips its own 15 % ($19.50), also the last one.
    const shares = [13000];
    expect(tipOn(card('130', '15'), { total: 26000, due: 26000, shares })).toBe(1950);
    expect(tipOn(card('130', '15'), { total: 26000, due: 13000, tipped: 1950, shares })).toBe(1950);
    // $100.00 paid in cash, then Entre 2 on the $160.00 left: the $80.00 share tips $12.00 ...
    const rest = { total: 26000, due: 16000, shares: [8000] };
    expect(tipOn(card('80', '15'), rest)).toBe(1200);
    // ... while "Cobrar el resto" ($160.00, no share) tips 15 % of the whole bill.
    expect(tipOn(card('160', '15'), rest)).toBe(3900);
  });

  it('a share never tips past the percent of the whole bill minus the tips taken (skeptic R1)', () => {
    // $100.00 on card with 15 % ($39.00), then Entre 2 on the $160.00 left: $0.00 more, not $12.00.
    const after = { total: 26000, due: 16000, tipped: 3900, shares: [8000] };
    expect(tipOn(card('80', '15'), after)).toBe(0);
    // $10.00 tipped on the cash part: the $80.00 share still tips its own $12.00 (under $29.00).
    expect(tipOn(card('80', '15'), { ...after, tipped: 1000 })).toBe(1200);
  });

  it('odd centavos: the percent of the bill is rounded once, then the tips taken come off exactly', () => {
    // 15 % of $100.03 = $15.0045 -> $15.00; $50.01 paid in cash, the $50.02 left tips $15.00.
    expect(tipOn(card('50.02', '15'), { total: 10003, due: 5002 })).toBe(1500);
    // 15 % of $260.01 = $39.0015 -> $39.00, minus $0.01 already tipped = $38.99.
    expect(tipOn(card('160.01', '15'), { total: 26001, due: 16001, tipped: 1 })).toBe(3899);
    // 12.5 % of $100.01 = $12.50125 -> $12.50 (half up once, never per part).
    expect(tipOn(card('40', '12.5'), { total: 10001, due: 4000 })).toBe(1250);
    // An odd share keeps its own rounding: 15 % of $50.01 = $7.5015 -> $7.50.
    expect(tipOn(card('50.01', '15'), { total: 10001, due: 10001, shares: [5001] })).toBe(750);
  });
});

describe('which amounts are a guest share (#2259, skeptic R1)', () => {
  it('$130.00 typed as cash of $260.00 with no tip: the rest by card at 15 % is $39.00', () => {
    // The payments look like "Entre 2" (rememberedSplit offers $130.00), but nobody tipped a share.
    const shares = guestShares({ tapped: null, remembered: 13000, tipped: 0 });
    expect(shares).toEqual([]);
    expect(tipOn(card('130', '15'), { total: 26000, due: 13000, shares })).toBe(3900);
  });

  it('a typed amount that equals a share is no share: 15 % of the whole bill', () => {
    const shares = guestShares({ tapped: null, remembered: null, tipped: 0 });
    expect(tipOn(card('130', '15'), { total: 26000, due: 26000, shares })).toBe(3900);
  });

  it('"Entre 2" tapped: that guest tips her half; the next half, offered by the split, tips its own', () => {
    const first = guestShares({ tapped: 13000, remembered: null, tipped: 0 });
    expect(first).toEqual([13000]);
    expect(tipOn(card('130', '15'), { total: 26000, due: 26000, shares: first })).toBe(1950);
    const next = guestShares({ tapped: null, remembered: 13000, tipped: 1950 });
    expect(next).toEqual([13000]);
    expect(tipOn(card('130', '15'), { total: 26000, due: 13000, tipped: 1950, shares: next })).toBe(
      1950,
    );
  });

  it('"Entre 3" of $100.00 at 15 %: $5.00 each, the last one included, $15.00 in all', () => {
    const tips = [0, 500, 1000].map((tipped, at) => {
      const due = [10000, 6666, 3333][at] ?? 0;
      const share = [3334, 3333, 3333][at] ?? 0;
      const shares = guestShares({
        tapped: at === 0 ? share : null,
        remembered: at === 0 ? null : share,
        tipped,
      });
      return tipOn(card(String(share / 100), '15'), { total: 10000, due, tipped, shares });
    });
    expect(tips).toEqual([500, 500, 500]);
  });
});
