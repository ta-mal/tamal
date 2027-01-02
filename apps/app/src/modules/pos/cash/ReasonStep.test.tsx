import type { Centavos, DenominationCount } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { clearLockedCount, lockCount } from './closeReason';
import { CloseStep, ReasonStep } from './ReasonStep';

const count = (denomination: number, n: number): DenominationCount => ({
  denomination: denomination as Centavos,
  count: n,
});
// $1,050.00 counted
const COUNTED = [count(50000, 2), count(5000, 1)];
const noop = () => Promise.resolve();

function reason(expected: number, start?: { chip: 'other' | 'change' | null; text: string }) {
  return renderToStaticMarkup(
    <ReasonStep
      counted={COUNTED}
      expected={expected}
      {...(start === undefined ? {} : { start })}
      onConfirm={noop}
      onClose={() => undefined}
    />,
  );
}

/** The submit button's tag, so disabled can be told from enabled. */
const submit = (html: string) => /<button[^>]*pos-submit[^>]*>/.exec(html)?.[0] ?? '';

describe('the reason step shows the figures, then asks why', () => {
  afterEach(() => {
    clearLockedCount('shift-1');
  });

  it('shows Debía haber, Contaste and Falta in the red styling, with the chips and one button', () => {
    const html = reason(110000);
    expect(html).toContain('Debía haber');
    expect(html).toContain('$1,100.00');
    expect(html).toContain('Contaste');
    expect(html).toContain('$1,050.00');
    expect(html).toContain('Falta $50.00');
    expect(html).toContain('cash-diff-short');
    expect(html).toContain('¿Por qué hay diferencia?');
    expect(html).toContain('Cambio mal dado');
    expect(html).toContain('Pago sin registrar');
    expect(html).toContain('Otro');
    expect(html).toContain('maxLength="500"');
    expect(html).toContain('Cerrar turno');
  });

  it('says Sobra and no red styling for a surplus', () => {
    const html = reason(100000);
    expect(html).toContain('Sobra $50.00');
    expect(html).not.toContain('cash-diff-short');
  });

  it('cannot go back to the count: no denomination fields', () => {
    const html = reason(110000);
    expect(html).not.toContain('count-');
    expect(html).not.toContain('Contado');
  });

  it('under $100.00 the button is enabled, the note is optional and nothing blocks it', () => {
    const html = reason(110000);
    expect(submit(html)).not.toContain('disabled');
    expect(html).toContain('Nota (opcional)');
    expect(html).not.toContain('Elige un motivo para cerrar.');
  });

  it('above $100.00 the button waits for a chip and says why', () => {
    const html = reason(120000); // $150.00 short
    expect(submit(html)).toContain('disabled');
    expect(html).toContain('Elige un motivo para cerrar.');
    expect(html).not.toContain('(opcional)');
  });

  it('above $100.00 a chosen chip opens the button', () => {
    const html = reason(120000, { chip: 'change', text: '' });
    expect(submit(html)).not.toContain('disabled');
    expect(html).not.toContain('Elige un motivo para cerrar.');
  });

  it('"Otro" without text keeps the button off and asks for the text, even for a small difference', () => {
    const html = reason(110000, { chip: 'other', text: '' });
    expect(submit(html)).toContain('disabled');
    expect(html).toContain('Escribe el motivo.');
    expect(html).not.toContain('(opcional)');
    const filled = reason(110000, { chip: 'other', text: 'Se cayó una moneda' });
    expect(submit(filled)).not.toContain('disabled');
  });
});

describe('closing the sheet and opening it again goes back to the locked reason step', () => {
  const step = () =>
    renderToStaticMarkup(
      <CloseStep
        shiftId="shift-1"
        expected={110000}
        onSave={noop}
        onClose={() => undefined}
        count={() => <p>THE-COUNT-SHEET</p>}
      />,
    );

  afterEach(() => {
    clearLockedCount('shift-1');
  });

  it('shows the count sheet while nothing is locked', () => {
    expect(step()).toContain('THE-COUNT-SHEET');
  });

  it('shows the reason step, with the same count, once the count is locked', () => {
    lockCount('shift-1', COUNTED);
    const html = step();
    expect(html).not.toContain('THE-COUNT-SHEET');
    expect(html).toContain('¿Por qué hay diferencia?');
    expect(html).toContain('$1,050.00');
    expect(html).toContain('Falta $50.00');
  });
});
