import { describe, expect, it } from 'vitest';
import { type Form, readDraft, switchMethod } from './draft';

// #1610 (waiter loop r12): a $85.00 take-out; the terminal fails after a 15 % card tip.
const CHECK = { due: 8500, total: 8500 };
const START: Form = {
  method: 'cash',
  amountText: '85.00',
  tip: 'none',
  tipText: '',
  tenderedText: '',
  reference: '',
};

describe('a tip belongs to the method it was picked on (#1610)', () => {
  it('a card tip does not follow the cashier to cash', () => {
    const card = { ...switchMethod(START, 'card'), tip: '15' };
    const cash = switchMethod(card, 'cash');
    expect(cash.method).toBe('cash');
    expect(cash.tip).toBe('none');
    // The $100 bill pays the $85.00 and gives $15.00 back, with no tip in it.
    expect(readDraft({ ...cash, tenderedText: '100' }, CHECK)).toMatchObject({
      ok: true,
      input: { method: 'cash', amount: 8500, tip: 0, tendered: 10000 },
      charged: 8500,
      change: 1500,
    });
  });

  it('back on the card, the tip picked there is there again', () => {
    const card = { ...switchMethod(START, 'card'), tip: 'other', tipText: '20' };
    const again = switchMethod(switchMethod(card, 'cash'), 'card');
    expect(again).toMatchObject({ method: 'card', tip: 'other', tipText: '20' });
  });

  it('a tip picked on cash does not pass to a card either, and cash keeps its own', () => {
    const cash = { ...START, tip: '10' };
    const card = switchMethod(cash, 'card');
    expect(card.tip).toBe('none');
    expect(switchMethod(card, 'cash').tip).toBe('10');
  });

  it('a reference belongs to its method too; tapping the same method changes nothing', () => {
    const card = { ...switchMethod(START, 'card'), reference: '4242', tip: '15' };
    expect(switchMethod(card, 'transfer')).toMatchObject({ reference: '', tip: 'none' });
    expect(switchMethod(card, 'card')).toBe(card);
  });
});
