import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { focusAndSelect, TipAmountField } from './TipAmountField';

/**
 * #2213 (proposed, recommended default, waiter loop r145): choosing the tip chip "Otra" focuses
 * and selects its field, as "Otro monto" does, so the keyboard comes up in one tap; the empty box
 * says what it is with the placeholder "Monto de propina".
 */
describe('the amount typed after the tip chip "Otra"', () => {
  it('says what it is while empty', () => {
    const html = renderToStaticMarkup(<TipAmountField value="" onChange={() => undefined} />);
    expect(html).toContain('placeholder="Monto de propina"');
    expect(html).toContain('aria-label="Monto de la propina"');
  });

  it('focuses and selects the field it is given', () => {
    const calls: string[] = [];
    focusAndSelect({
      focus: () => calls.push('focus'),
      select: () => calls.push('select'),
    });
    expect(calls).toEqual(['focus', 'select']);
  });

  it('does nothing when the field is not there', () => {
    const spy = vi.fn();
    expect(() => {
      focusAndSelect(null);
    }).not.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
});
