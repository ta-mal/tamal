import { describe, expect, it } from 'vitest';
import { cutoffLabel } from '../../../local/kitchenMarks';
import { KS } from './soldOutStrings';

/** #1877: the one button and the toast count the dishes. */
describe('the several-dishes wording', () => {
  it('counts the dishes on the button and in the toast', () => {
    expect(KS.agotarN(1)).toBe('Agotar 1 platillo');
    expect(KS.agotarN(3)).toBe('Agotar 3 platillos');
    expect(KS.chosenNames(['Flan'])).toBe('Elegido: Flan');
    expect(KS.chosenNames(['Flan', 'Pozole'])).toBe('Elegidos: Flan, Pozole');
    expect(KS.markedOutMany(3)).toBe('3 platillos quedaron agotados.');
    expect(KS.noMatch('aguacate')).toBe('Ningún platillo ni ingrediente se llama “aguacate”.');
  });
});

/** #1728: the cutoff reads as Mexican Spanish says the hour ("a la 1:30", "a las 5:00"). */
describe('the "Por hoy" cutoff text', () => {
  it('says "a las" for most hours and "a la" for one o’clock', () => {
    expect(KS.pickSub(cutoffLabel('05:00:00'))).toBe(
      'Toca los platillos que se acabaron. Con “Por hoy” vuelven a la venta en automático a las 5:00.',
    );
    expect(KS.listSub(cutoffLabel('01:30:00'))).toBe(
      'Los de “por hoy” vuelven a la venta en automático a la 1:30. Toca “Hay de nuevo” si vuelve a haber antes.',
    );
  });
});
