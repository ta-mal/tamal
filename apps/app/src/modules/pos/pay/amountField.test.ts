import { describe, expect, it } from 'vitest';
import { amountReason, selectOnFocus } from './amountField';
import { readDraft, type Form } from './draft';
import { parsePesos } from './pesos';

/**
 * #2349 (waiter loop r178): "Monto a cobrar" comes filled with what is owed. Tapping it selects it
 * all, as "Otro monto" does, so typing 50 replaces it (never 5080.00), and an amount Cobrar cannot
 * take says why under the field, before anybody taps the greyed button.
 */
describe('the "Monto a cobrar" field', () => {
  it('selects everything it holds when it takes the focus', () => {
    const calls: string[] = [];
    selectOnFocus({ currentTarget: { select: () => calls.push('select') } });
    expect(calls).toEqual(['select']);
  });

  it.each([
    ['50', 5000],
    ['50.5', 5050],
    ['1,234.56', 123456],
  ])('reads %s as %i centavos, never through a float', (text, centavos) => {
    expect(parsePesos(text)).toBe(centavos);
  });

  it('says what is owed when a card amount is over it', () => {
    expect(amountReason('5080.00', 8000, 'card')).toBe('Son $80.00 por cobrar');
    expect(amountReason('1,234.56', 8000, 'card')).toBe('Son $80.00 por cobrar');
    expect(amountReason('80.01', 8000, 'transfer')).toBe('Son $80.00 por cobrar');
  });

  it('says nothing for an amount up to what is owed', () => {
    expect(amountReason('50', 8000, 'card')).toBeNull();
    expect(amountReason('50.5', 8000, 'card')).toBeNull();
    expect(amountReason('80.00', 8000, 'card')).toBeNull();
    expect(amountReason('0.01', 8000, 'cash')).toBeNull();
  });

  it('points cash over what is owed to Recibido, where the change comes from', () => {
    expect(amountReason('100', 8000, 'cash')).toBe(
      'Son $80.00 por cobrar. Lo que te dieron va en Recibido.',
    );
  });

  it('says an amount of zero or below is no charge', () => {
    const zero = 'El monto debe ser mayor a $0.00.';
    expect(amountReason('0', 8000, 'card')).toBe(zero);
    expect(amountReason('0.00', 8000, 'cash')).toBe(zero);
    expect(amountReason('-5', 8000, 'card')).toBe(zero);
    expect(amountReason('-$50.00', 8000, 'cash')).toBe(zero);
  });

  it('leaves a blank field or one that is no amount to the Cobrar message', () => {
    expect(amountReason('', 8000, 'card')).toBeNull();
    expect(amountReason('abc', 8000, 'card')).toBeNull();
  });

  it('still gives change for cash handed over above what is owed', () => {
    const form: Form = {
      method: 'cash',
      amountText: '80.00',
      tip: 'none',
      tipText: '',
      tenderedText: '100',
      reference: '',
    };
    expect(amountReason(form.amountText, 8000, 'cash')).toBeNull();
    const draft = readDraft(form, { total: 13000, due: 8000 });
    expect(draft).toMatchObject({ ok: true, charged: 8000, change: 2000 });
  });
});
