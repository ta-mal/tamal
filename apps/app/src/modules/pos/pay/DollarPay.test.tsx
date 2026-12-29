import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DOLLARS } from '../../../stringsDollars';
import { DollarPay } from './DollarPay';
import { readDollarDraft } from './dollars';

/** TM-2105 (proposed, design 08 section 6.1): the "Dólares" block of Cobrar. */
const check = { due: 30000, total: 30000 };
const form = (usdText: string) => ({
  method: 'cash' as const,
  amountText: '300.00',
  tip: 'none',
  tipText: '',
  tenderedText: '',
  reference: '',
  dollars: true as const,
  usdText,
});

function block(usdText: string): string {
  return renderToStaticMarkup(
    <DollarPay
      rate="17.25"
      charged={30000}
      usdText={usdText}
      draft={readDollarDraft(form(usdText), check, '17.25')}
      busy={false}
      onType={() => undefined}
      onBill={() => undefined}
    />,
  );
}

describe('Cobrar in dollars', () => {
  it('reads the day’s rate and offers the bills that cover the due, then Otro', () => {
    const html = block('');
    expect(html).toContain(DOLLARS.todayRate('17.25'));
    expect(html).toContain('>US$20<');
    expect(html).toContain('>US$50<');
    expect(html).toContain('>US$100<');
    expect(html).not.toContain('>US$10<');
    expect(html).toContain(`>${DOLLARS.other}<`);
    expect(html).toContain(DOLLARS.paysWith);
  });

  it('says what the dollars are worth at the rate, and the change in pesos', () => {
    const html = block('20');
    expect(html).toContain('US$20.00 = $345.00 al tipo de cambio 17.25');
    expect(html).toContain('Cambio $45.00');
  });

  it('dollars worth less than the due say what they cover', () => {
    const html = block('10');
    expect(html).toContain('US$10.00 = $172.50 al tipo de cambio 17.25');
    expect(html).toContain(DOLLARS.partial('$172.50'));
  });
});
