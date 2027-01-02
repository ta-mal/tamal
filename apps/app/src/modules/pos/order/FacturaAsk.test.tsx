import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FACTURA_ES as F } from '../facturaStrings';
import {
  canSaveFactura,
  FacturaAsk,
  FacturaButton,
  FacturaForm,
  type FacturaValues,
  NO_FACTURA_VALUES,
} from './FacturaAsk';

const RFC = 'EKU9003173C9';
const none = () => undefined;

const html = (values: FacturaValues, touched: string[] = [], done = false) =>
  renderToStaticMarkup(
    <FacturaForm
      values={values}
      touched={new Set(touched) as never}
      busy={false}
      done={done}
      failed={false}
      onChange={none}
      onLeave={none}
      onSave={none}
      onClose={none}
    />,
  );

/** The Guardar button's own tag. */
const saveTag = (markup: string) =>
  /<button[^>]*data-testid="factura-save"[^>]*>/.exec(markup)?.[0];

describe('"Pide factura" (#1904)', () => {
  it('Guardar is disabled until the RFC and the correo pass', () => {
    expect(canSaveFactura(NO_FACTURA_VALUES)).toBe(false);
    expect(saveTag(html(NO_FACTURA_VALUES))).toContain('disabled');
    const rfcOnly = { ...NO_FACTURA_VALUES, rfc: RFC };
    expect(saveTag(html(rfcOnly))).toContain('disabled');
    const valid = { ...rfcOnly, email: 'guest@taqueria.example' };
    expect(canSaveFactura(valid)).toBe(true);
    expect(saveTag(html(valid))).not.toContain('disabled');
    // a postal code given must pass too
    expect(canSaveFactura({ ...valid, postal: '441' })).toBe(false);
  });

  it('shows a problem only for a field the waiter has left', () => {
    const typed = { ...NO_FACTURA_VALUES, rfc: 'ABC', email: 'x' };
    expect(html(typed)).not.toContain(F.rfcProblem);
    const after = html(typed, ['rfc', 'email']);
    expect(after).toContain(F.rfcProblem);
    expect(after).toContain(F.emailProblem);
  });

  it('says the generic RFC is accepted, with its hint', () => {
    const generic = { ...NO_FACTURA_VALUES, rfc: 'XAXX010101000' };
    const markup = html(generic, ['rfc']);
    expect(markup).toContain(F.genericRfc);
    expect(markup).not.toContain(F.rfcProblem);
    expect(html({ ...NO_FACTURA_VALUES, rfc: RFC })).not.toContain(F.genericRfc);
  });

  it('types the fields as the tablet needs', () => {
    const markup = html(NO_FACTURA_VALUES);
    expect(markup).toMatch(/<input[^>]*data-testid="factura-rfc"[^>]*/);
    const rfc = /<input[^>]*data-testid="factura-rfc"[^>]*>/.exec(markup)?.[0] ?? '';
    expect(rfc).toContain('autoComplete="off"');
    expect(rfc).toContain('autoCapitalize="characters"');
    const email = /<input[^>]*data-testid="factura-email"[^>]*>/.exec(markup)?.[0] ?? '';
    expect(email).toContain('inputMode="email"');
    const postal = /<input[^>]*data-testid="factura-postal"[^>]*>/.exec(markup)?.[0] ?? '';
    expect(postal).toContain('inputMode="numeric"');
  });

  it('after saving it says "Factura pedida" and the sheet says it is noted: no RFC, no email anywhere', () => {
    const markup =
      renderToStaticMarkup(<FacturaButton asked onOpen={none} />) +
      html(NO_FACTURA_VALUES, [], true);
    expect(markup).toContain(F.asked);
    expect(markup).toContain('data-testid="factura-asked"');
    expect(markup).toContain(F.saved);
    expect(markup).not.toContain(RFC);
    expect(markup).not.toContain('taqueria.example');
    expect(markup).not.toContain('factura-ask"'); // the button is gone
  });

  it('under "Factura pedida" it still offers "Pedir de nuevo" (TM-2325)', () => {
    const markup = renderToStaticMarkup(<FacturaButton asked onOpen={none} />);
    expect(markup).toContain('data-testid="factura-ask-again"');
    expect(markup).toContain(F.askAgain);
  });

  it('offers the button before it is asked, and nothing without a person at the tablet', () => {
    expect(renderToStaticMarkup(<FacturaButton asked={false} onOpen={none} />)).toContain(F.ask);
    expect(renderToStaticMarkup(<FacturaAsk orderId="o" checkId={null} />)).toBe('');
  });
});
