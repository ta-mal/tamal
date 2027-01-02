import type { Centavos, FloatCorrection, Shift } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { OpenedLine } from './ShiftHead';
import { time } from './Ledger';

// TM-2258 ("fondo-corregir"): who may reopen reads the float with "Corregir" beside it, and after
// a correction "Fondo inicial $500.00 (antes $50.00, corrigió Marisol)". A cashier's count stays
// blind (#1666, #1736): a quiet "Corregir fondo" under the opening line, and after a correction
// only "Fondo corregido" with the manager's name, never an amount.
const T = S.pos.cash;
const MANAGER = ['pos.reopen', 'pos.shift', 'pos.cash_movement', 'pos.pay', 'pos.sell'];
const CASHIER = ['pos.shift', 'pos.cash_movement', 'pos.pay', 'pos.sell'];
const MARISOL = '0195f000-0000-7000-8000-000000000001';
const BETO = '0195f000-0000-7000-8000-000000000002';
const OPENED = '2026-12-31T21:35:00.000Z';

const shift = (over: Partial<Shift> = {}): Shift => ({
  id: '0195f000-0000-7000-8000-0000000000aa',
  location_id: '0195f000-0000-7000-8000-0000000000bb',
  device_id: '0195f000-0000-7000-8000-0000000000cc',
  business_date: '2026-12-31',
  opened_at: OPENED,
  opened_by: MARISOL,
  opening_float: 5000 as Centavos,
  status: 'open',
  updated_at: OPENED,
  flags: [],
  received: [],
  ...over,
});

const fix = (over: Partial<FloatCorrection> = {}): FloatCorrection => ({
  id: '0195f000-0000-7000-8000-0000000000f1',
  at: '2026-12-31T21:36:00.000Z',
  by: MARISOL,
  opening_float: 50000 as Centavos,
  reason: 'Error de captura',
  flags: [],
  ...over,
});

const names = new Map([
  [MARISOL, 'Marisol'],
  [BETO, 'Beto'],
]);
const line = (s: Shift, permissions: readonly string[], onFixFloat?: () => void) =>
  renderToStaticMarkup(
    <OpenedLine
      shift={s}
      staffNames={names}
      permissions={permissions}
      {...(onFixFloat === undefined ? {} : { onFixFloat })}
    />,
  );
const noop = () => undefined;

describe('Caja corrects the opening float (TM-2258)', () => {
  it('a manager reads "Corregir" beside the float', () => {
    const html = line(shift(), MANAGER, noop);
    expect(html).toContain(`Fondo inicial $50.00 · abrió Marisol ${time(OPENED)}`);
    expect(html).toContain(`>${T.floatFix}</button>`);
  });

  it('no link where Caja offers none (closed, or 20 corrections)', () => {
    expect(line(shift(), MANAGER)).not.toContain('<button');
    expect(line(shift(), CASHIER)).not.toContain('<button');
  });

  it('after a correction a manager reads the corrected float, the one before and who', () => {
    const html = line(shift({ float_corrections: [fix()] }), MANAGER, noop);
    expect(html).toContain(
      `Fondo inicial $500.00 (antes $50.00, corrigió Marisol) · abrió Marisol ${time(OPENED)}`,
    );
  });

  it('a flagged correction does not stand: the line reads as opened', () => {
    const flagged = fix({ flags: ['identity_unverified'] });
    const html = line(shift({ float_corrections: [flagged] }), MANAGER, noop);
    expect(html).toContain('Fondo inicial $50.00 · abrió');
    expect(html).not.toContain('antes');
  });

  it('a cashier gets a quiet "Corregir fondo" and no amount anywhere', () => {
    const html = line(shift({ opened_by: BETO }), CASHIER, noop);
    expect(html).toContain(`Abrió Beto a las ${time(OPENED)}`);
    expect(html).toContain(`>${T.floatFixBlind}</button>`);
    expect(html).not.toContain('$');
  });

  it('after a correction a cashier reads only "Fondo corregido" and the manager, never an amount', () => {
    const allowed = fix({ by: BETO, authorized_by: MARISOL, authorization_proof: 'x' });
    const html = line(shift({ opened_by: BETO, float_corrections: [allowed] }), CASHIER, noop);
    expect(html).toContain(T.floatFixedBlind('Marisol'));
    expect(html).not.toContain('$');
    expect(html).not.toContain('antes');
  });
});
