import { describe, expect, it } from 'vitest';
import { pesosText, parsePesos } from './pesos';

describe('reading what the cashier typed', () => {
  it.each([
    ['500', 50000],
    ['430.50', 43050],
    ['430.5', 43050],
    ['$1,250.05', 125005],
    [' 70 ', 7000],
    ['0', 0],
    ['0.07', 7],
    ['19.99', 1999],
  ])('%s is %i centavos', (text, centavos) => {
    expect(parsePesos(text)).toBe(centavos);
  });

  it.each(['', 'abc', '1.234', '-5', '1e3', '12,5', '.5', '5.', '1 000', '99999999'])(
    '%s is not an amount',
    (text) => {
      expect(parsePesos(text)).toBeNull();
    },
  );

  it('never goes through a float: 19.99 and 0.07 stay exact', () => {
    expect(parsePesos('0.29')).toBe(29);
    expect(parsePesos('1.15')).toBe(115);
    expect(parsePesos('4.35')).toBe(435);
  });

  it('writes centavos back as the text a field shows', () => {
    expect(pesosText(43050)).toBe('430.50');
    expect(pesosText(50000)).toBe('500.00');
    expect(pesosText(7)).toBe('0.07');
    expect(pesosText(0)).toBe('0.00');
  });
});
