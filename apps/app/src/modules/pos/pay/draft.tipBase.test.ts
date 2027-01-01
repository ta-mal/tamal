import { describe, expect, it } from 'vitest';
import { type CheckDue, type Form, guestShares, readDraft } from './draft';

// #2259 ("propina-total", ERMO 2027-01-01): once part of the bill is paid, a tip preset is a
// percent of the whole bill, minus the tips already taken on it; a guest's share keeps its own tip.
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

  it('a tip already taken on the bill is taken off: $10.00 tipped, 15 % adds $29.00', () => {
    expect(tipOn(card('160', '15'), { total: 26000, due: 16000, tipped: 1000 })).toBe(2900);
  });

  it('a first part tipped at 15 % leaves the rest of the 15 % for the last part, never twice', () => {
    // $100.00 on card at 15 % before anything is paid: $15.00; the $160.00 left adds $24.00.
    expect(tipOn(card('100', '15'), { total: 26000, due: 26000 })).toBe(1500);
    expect(tipOn(card('160', '15'), { total: 26000, due: 16000, tipped: 1500 })).toBe(2400);
  });

  it('never a negative tip: tips already over the percent give $0.00', () => {
    expect(tipOn(card('160', '10'), { total: 26000, due: 16000, tipped: 3000 })).toBe(0);
    expect(tipOn(card('160', '10'), { total: 26000, due: 16000, tipped: 2600 })).toBe(0);
  });

  it('"Entre N" keeps its per-share tip; the rest of a part payment does not', () => {
    // $100.00 paid in cash, then "Entre 2" tapped on the $160.00 left: the $80.00 share tips $12.00 ...
    const rest = { total: 26000, due: 16000, shares: [8000] };
    expect(tipOn(card('80', '15'), rest)).toBe(1200);
    // ... while "Cobrar el resto" ($160.00, no share) tips 15 % of the whole bill.
    expect(tipOn(card('160', '15'), rest)).toBe(3900);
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

describe('which amounts are a guest share (#2259, skeptic R1, R2)', () => {
  it('a typed amount that equals an "Entre 2" share, not tapped, after a part: the whole bill', () => {
    // $60.00 paid in cash of $260.00; $100.00 typed ("Entre 2" would be $100.00 too).
    const shares = guestShares({ tapped: null, remembered: null });
    expect(shares).toEqual([]);
    expect(tipOn(card('100', '15'), { total: 26000, due: 20000, shares })).toBe(3900);
  });

  it('the share a remembered split offers tips itself, as the sheet shows it chosen', () => {
    // "Entre 2" of $260.00: guest 1 paid $130.00 in cash with no tip; guest 2 at 15 %: $19.50.
    const shares = guestShares({ tapped: null, remembered: 13000 });
    expect(shares).toEqual([13000]);
    expect(tipOn(card('130', '15'), { total: 26000, due: 13000, shares })).toBe(1950);
  });

  it('guests of one split tip different percents: each keeps her own', () => {
    // "Entre 2" of $260.00: guest 1 at 20 % ($26.00), guest 2 at 15 %: $19.50, not $13.00.
    expect(tipOn(card('130', '20'), { total: 26000, due: 26000, shares: [13000] })).toBe(2600);
    const next = guestShares({ tapped: null, remembered: 13000 });
    expect(tipOn(card('130', '15'), { total: 26000, due: 13000, tipped: 2600, shares: next })).toBe(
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
      });
      return tipOn(card(String(share / 100), '15'), { total: 10000, due, tipped, shares });
    });
    expect(tips).toEqual([500, 500, 500]);
  });
});
