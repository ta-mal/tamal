import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DOLLARS } from '../../../stringsDollars';
import { DollarCountRow, DollarResult, usdCounted, usdVerdict } from './DollarCount';

/** TM-2105 (proposed, design 08 section 6.2): the dollars of the count sheet and its result. */
describe('the count sheet’s dollars row', () => {
  it('is a typed total in dollars and cents, after the peso bills', () => {
    const html = renderToStaticMarkup(<DollarCountRow value="" onChange={() => undefined} />);
    expect(html).toContain(DOLLARS.countRow);
    expect(html).toContain(DOLLARS.countHint);
    expect(html).toContain('inputMode="decimal"');
  });

  it('reads blank as not counted, else US cents, and says what to fix', () => {
    expect(usdCounted('')).toEqual({ ok: true, cents: null });
    expect(usdCounted(' 45.5 ')).toEqual({ ok: true, cents: 4550 });
    expect(usdCounted('0')).toEqual({ ok: true, cents: 0 });
    expect(usdCounted('cuarenta')).toEqual({ ok: false });
    const html = renderToStaticMarkup(<DollarCountRow value="x" onChange={() => undefined} />);
    expect(html).toContain(DOLLARS.countBad);
  });
});

describe('the result in dollars', () => {
  it('says Cuadra, Falta US$5.00 (in Loss Red) or Sobra US$5.00', () => {
    expect(usdVerdict(0)).toEqual({ text: DOLLARS.even, kind: 'exact' });
    expect(usdVerdict(-500)).toEqual({ text: DOLLARS.short('US$5.00'), kind: 'short' });
    expect(usdVerdict(500)).toEqual({ text: DOLLARS.over('US$5.00'), kind: 'over' });
  });

  it('shows Debía haber · Contaste · Diferencia', () => {
    const html = renderToStaticMarkup(
      <DollarResult expected={4500} counted={4000} difference={-500} />,
    );
    expect(html).toContain(DOLLARS.usdTitle);
    expect(html).toContain(DOLLARS.shouldHave);
    expect(html).toContain('US$45.00');
    expect(html).toContain(DOLLARS.counted);
    expect(html).toContain('US$40.00');
    expect(html).toContain(DOLLARS.short('US$5.00'));
    expect(html).toContain('cash-diff-short');
  });

  it('a close with no dollar count says so', () => {
    const html = renderToStaticMarkup(
      <DollarResult expected={2000} counted={null} difference={-2000} />,
    );
    expect(html).toContain(DOLLARS.notCounted);
    expect(html).toContain(DOLLARS.short('US$20.00'));
  });
});
