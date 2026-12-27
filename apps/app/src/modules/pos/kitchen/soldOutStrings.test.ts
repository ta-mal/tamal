import { describe, expect, it } from 'vitest';
import { cutoffLabel } from '../../../local/kitchenMarks';
import { KS } from './soldOutStrings';

/** #1728: the cutoff reads as Mexican Spanish says the hour ("a la 1:30", "a las 5:00"). */
describe('the "Por hoy" cutoff text', () => {
  it('says "a las" for most hours and "a la" for one o’clock', () => {
    expect(KS.pickSub(cutoffLabel('05:00:00'))).toBe(
      'Toca el platillo que se acabó. Con “Por hoy” vuelve a la venta en automático a las 5:00.',
    );
    expect(KS.listSub(cutoffLabel('01:30:00'))).toBe(
      'Los de “por hoy” vuelven a la venta en automático a la 1:30. Toca “Hay de nuevo” si vuelve a haber antes.',
    );
  });
});
