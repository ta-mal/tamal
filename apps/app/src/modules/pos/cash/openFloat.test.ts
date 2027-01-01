import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { openingFloatOf } from './openFloat';

// TM-2258 (waiter loop r151): the opening float accepts $0, so an empty field asks for the float
// and says it may be $0, never "mayor que cero".
describe('the float typed on "Abrir turno"', () => {
  it('asks for the float, saying it may be $0, when the field is empty or unreadable', () => {
    expect(openingFloatOf('')).toEqual({ error: 'Escribe el fondo (puede ser $0)' });
    expect(openingFloatOf('   ')).toEqual({ error: S.pos.cash.floatEmpty });
    expect(openingFloatOf('abc')).toEqual({ error: S.pos.cash.floatEmpty });
    expect(S.pos.cash.floatEmpty).not.toContain('mayor que cero');
  });

  it('takes 0 and any amount in pesos', () => {
    expect(openingFloatOf('0')).toEqual({ cents: 0 });
    expect(openingFloatOf('50')).toEqual({ cents: 5000 });
    expect(openingFloatOf('$1,500.50')).toEqual({ cents: 150050 });
  });

  it('leaves the words of other amount fields as they were', () => {
    expect(S.pos.errors.invalid_amount).toContain('mayor que cero');
  });
});
