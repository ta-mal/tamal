import { describe, expect, it } from 'vitest';
import { type Form, readDraft, totalDue } from './draft';

const CHECK = { due: 43000, total: 43000 };
const form = (more: Partial<Form> = {}): Form => ({
  method: 'cash',
  amountText: '430.00',
  tip: 'none',
  tipText: '',
  tenderedText: '',
  reference: '',
  ...more,
});

describe('the card terminal (#1399)', () => {
  const card = (more: Partial<Form> = {}) => form({ method: 'card', ...more });
  it('none in use: the payment names none and nothing is asked', () => {
    const draft = readDraft(card(), CHECK, []);
    expect(draft).toMatchObject({ ok: true });
    expect(draft.ok && draft.input).not.toHaveProperty('terminalId');
  });
  it('one in use: it is the one, with no tap', () => {
    expect(readDraft(card(), CHECK, ['t1'])).toMatchObject({
      ok: true,
      input: { terminalId: 't1' },
    });
  });
  it('two in use: asks until one is picked, and an id not in use does not count', () => {
    expect(readDraft(card(), CHECK, ['t1', 't2'])).toEqual({
      ok: false,
      problem: 'terminal_missing',
    });
    expect(readDraft(card({ terminalId: 'old' }), CHECK, ['t1', 't2'])).toMatchObject({
      ok: false,
      problem: 'terminal_missing',
    });
    expect(readDraft(card({ terminalId: 't2' }), CHECK, ['t1', 't2'])).toMatchObject({
      ok: true,
      input: { terminalId: 't2' },
    });
  });
  it('terminals not read yet: a card waits, never reads as none; cash does not wait', () => {
    expect(readDraft(card(), CHECK, null)).toEqual({ ok: false, problem: 'terminals_loading' });
    expect(readDraft(form(), CHECK, null)).toMatchObject({ ok: true });
  });
  it('cash never asks', () => {
    expect(readDraft(form(), CHECK, ['t1', 't2'])).toMatchObject({ ok: true });
  });
});

describe('what the cashier typed, read as a payment', () => {
  it('cash left blank is the exact amount, with no change', () => {
    expect(readDraft(form(), CHECK)).toEqual({
      ok: true,
      input: { method: 'cash', amount: 43000, tip: 0, tendered: 43000 },
      charged: 43000,
      change: 0,
    });
  });

  it('$500.00 on a $430.00 check is $70.00 of change', () => {
    const draft = readDraft(form({ tenderedText: '500' }), CHECK);
    expect(draft).toMatchObject({ ok: true, change: 7000, charged: 43000 });
  });

  it('a tip preset is a percent of the amount charged, rounded half up, and joins what is charged', () => {
    // 15 % of $430.00 = $64.50
    const draft = readDraft(form({ tip: '15', tenderedText: '500' }), CHECK);
    expect(draft).toMatchObject({
      ok: true,
      input: { tip: 6450, amount: 43000, tendered: 50000 },
      charged: 49450,
      change: 550,
    });
  });

  it('parts of a bill never add the percent twice', () => {
    // $90.00 paid $30.00 + $60.00 at 10 %: $3.00 + $6.00 = $9.00, not $18.00. #2259: the second
    // is 10 % of the whole bill minus the $3.00 already tipped.
    const check = { due: 9000, total: 9000 };
    const first = readDraft(form({ amountText: '30', tip: '10' }), check);
    expect(first).toMatchObject({ ok: true, input: { tip: 300 } });
    const second = readDraft(form({ amountText: '60', tip: '10' }), {
      due: 6000,
      total: 9000,
      tipped: 300,
    });
    expect(second).toMatchObject({ ok: true, input: { tip: 600 } });
  });

  it('a typed tip above the whole check is not accepted', () => {
    expect(readDraft(form({ tip: 'other', tipText: '430.01' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'tip_over',
    });
    expect(readDraft(form({ tip: 'other', tipText: '430' }), CHECK)).toMatchObject({ ok: true });
  });

  it('the tips already on the check count against the cap', () => {
    const draft = readDraft(form({ tip: 'other', tipText: '10' }), {
      due: 43000,
      total: 43000,
      tipped: 42500,
    });
    expect(draft).toMatchObject({ ok: false, problem: 'tip_over' });
  });

  it('a tip that would take the check past the money cap is refused, never thrown (#999)', () => {
    const MAX = Number.MAX_SAFE_INTEGER;
    const near = { due: MAX, total: MAX, tipped: MAX - 5 };
    expect(readDraft(form({ tip: 'other', tipText: '100' }), near)).toMatchObject({
      ok: false,
      problem: 'tip_over',
    });
    // Just inside the cap is still a payment.
    expect(readDraft(form({ tip: 'other', tipText: '0.05' }), near)).toMatchObject({ ok: true });
  });

  it('the last small payment of a bill can carry the tip of the whole check', () => {
    // $500.00 check, $490.00 paid; $10.00 left by card with a $75.00 tip for the table.
    const draft = readDraft(
      form({ method: 'card', reference: '4242', amountText: '10', tip: 'other', tipText: '75' }),
      { due: 1000, total: 50000 },
    );
    expect(draft).toMatchObject({ ok: true, input: { amount: 1000, tip: 7500 } });
  });

  it('a card payment works with no reference (D21), but never with a card number', () => {
    for (const blank of ['', '  ']) {
      expect(readDraft(form({ method: 'card', reference: blank }), CHECK)).toEqual({
        ok: true,
        input: { method: 'card', amount: 43000, tip: 0, reference: null },
        charged: 43000,
        change: null,
      });
    }
    expect(
      readDraft(form({ method: 'card', reference: '4242 4242 4242 4242' }), CHECK),
    ).toMatchObject({ ok: false, problem: 'reference_bad' });
  });

  // TM-1895 (waiter loop r66): a one-character key asks again, in the same words as no key.
  it('a transfer key under 4 characters asks again', () => {
    expect(readDraft(form({ method: 'transfer', reference: 'A' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'reference_bad',
    });
    expect(readDraft(form({ method: 'transfer', reference: 'AB1' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'reference_bad',
    });
  });

  it('a transfer needs its tracking key, takes a tip and has no change', () => {
    expect(readDraft(form({ method: 'transfer', reference: ' ' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'reference_bad',
    });
    expect(
      readDraft(form({ method: 'transfer', reference: '4242424242424242' }), CHECK),
    ).toMatchObject({ ok: false, problem: 'reference_bad' });
    expect(
      readDraft(
        form({ method: 'transfer', reference: 'MBAN0100', tip: 'other', tipText: '43' }),
        CHECK,
      ),
    ).toEqual({
      ok: true,
      input: { method: 'transfer', amount: 43000, tip: 4300, reference: 'MBAN0100' },
      charged: 47300,
      change: null,
    });
  });

  it('an other payment needs to say what it was', () => {
    expect(readDraft(form({ method: 'other', reference: '' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'reference_bad',
    });
    expect(readDraft(form({ method: 'other', reference: 'Vale 12' }), CHECK)).toMatchObject({
      ok: true,
      input: { method: 'other', amount: 43000, tip: 0, reference: 'Vale 12' },
      change: null,
    });
  });

  it('a typed tip', () => {
    const draft = readDraft(form({ tip: 'other', tipText: '58' }), CHECK);
    expect(draft).toMatchObject({ ok: true, input: { tip: 5800 }, charged: 48800 });
  });

  it('a partial payment: $300.00 of $580.00, the rest stays due', () => {
    const draft = readDraft(form({ amountText: '300' }), {
      due: 58000,
      total: 58000,
    });
    expect(draft).toMatchObject({ ok: true, input: { amount: 30000 } });
  });

  it('says how much is missing when the cash does not cover it', () => {
    expect(readDraft(form({ tenderedText: '400' }), CHECK)).toEqual({
      ok: false,
      problem: 'cash_short',
      missing: 3000,
    });
  });

  it('refuses an amount above what is due, a blank, a zero and a bad tip', () => {
    expect(readDraft(form({ amountText: '430.01' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'amount_over',
    });
    expect(readDraft(form({ amountText: '' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'amount_bad',
    });
    expect(readDraft(form({ amountText: '0' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'amount_bad',
    });
    expect(readDraft(form({ tip: 'other', tipText: '1.234' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'tip_bad',
    });
  });

  it('refuses a cash amount that is not an amount', () => {
    expect(readDraft(form({ tenderedText: 'mucho' }), CHECK)).toMatchObject({
      ok: false,
      problem: 'tendered_bad',
    });
  });

  it('a card payment keeps the reference and has no cash', () => {
    const draft = readDraft(
      form({ method: 'card', reference: '4242', tenderedText: '999' }),
      CHECK,
    );
    expect(draft).toEqual({
      ok: true,
      input: { method: 'card', amount: 43000, tip: 0, reference: '4242' },
      charged: 43000,
      change: null,
    });
  });
});

describe('what the checks still owe, together (#999)', () => {
  const MAX = Number.MAX_SAFE_INTEGER;

  it('adds the dues, ignoring any that are 0 or less', () => {
    expect(totalDue([])).toBe(0);
    expect(totalDue([6500, 0, -200, 1000])).toBe(7500);
  });

  it('stops at the money cap instead of losing precision', () => {
    expect(totalDue([MAX - 10, MAX - 10])).toBe(MAX);
    expect(totalDue([MAX, MAX, -MAX])).toBe(MAX);
  });
});
