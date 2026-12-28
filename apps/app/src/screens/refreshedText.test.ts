import { describe, expect, it } from 'vitest';
import { refreshedText } from './refreshedText';

/**
 * #1884 (proposed, recommended default, waiter loop r63): "¿No apareces? Actualizar" on
 * "¿Quién eres?" says why someone is missing when the list holds people with no PIN: how many,
 * never who (anybody at the tablet reads it), and what to do.
 */
describe('what "Actualizar" answers (#1884)', () => {
  it('keeps "Lista al día." when nobody is hidden', () => {
    expect(refreshedText(0)).toBe('Lista al día.');
  });

  it('counts one person with no PIN', () => {
    expect(refreshedText(1)).toBe(
      'Lista al día. 1 persona sin PIN no aparece: pide a un gerente que le asigne uno.',
    );
  });

  it('counts several', () => {
    expect(refreshedText(3)).toBe(
      'Lista al día. 3 personas sin PIN no aparecen: pide a un gerente que les asigne uno.',
    );
  });
});
