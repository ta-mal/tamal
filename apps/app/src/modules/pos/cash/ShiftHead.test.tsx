import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Centavos, Shift } from '@tamal/api-client';
import { OpenedLine } from './ShiftHead';
import { time } from './Ledger';

const MANAGER = ['pos.reopen', 'pos.shift', 'pos.cash_movement', 'pos.pay', 'pos.sell'];
const CASHIER = ['pos.shift', 'pos.cash_movement', 'pos.pay', 'pos.sell'];
const LAURA = '0195f000-0000-7000-8000-000000000001';
const OPENED = '2026-12-27T12:05:00.000Z';

function shift(over: Partial<Shift> = {}): Shift {
  return {
    id: '0195f000-0000-7000-8000-0000000000aa',
    location_id: '0195f000-0000-7000-8000-0000000000bb',
    device_id: '0195f000-0000-7000-8000-0000000000cc',
    business_date: '2026-12-27',
    opened_at: OPENED,
    opened_by: LAURA,
    opening_float: 50000 as Centavos,
    status: 'open',
    updated_at: OPENED,
    flags: [],
    received: [],
    ...over,
  };
}

const names = new Map([[LAURA, 'Laura']]);
const line = (s: Shift, permissions: readonly string[], who = names) =>
  renderToStaticMarkup(<OpenedLine shift={s} staffNames={who} permissions={permissions} />);

describe('Caja says who opened the drawer, with how much to who may reopen (#1736)', () => {
  it('a manager reads the float, who opened it and when', () => {
    expect(line(shift(), MANAGER)).toContain(`Fondo inicial $500.00 · abrió Laura ${time(OPENED)}`);
  });

  it('a cashier reads who opened it and when, never the float', () => {
    // A float of $1,000.00 with her own cash in of $250.00, payout of $100.00 and drop of $500.00
    // on the list would give the drawer's $650.00 on a shift with no cash sale yet (#1666): the
    // float is an open drawer's figure, so her line carries no amount at all.
    const html = line(shift({ opening_float: 100000 as Centavos }), CASHIER);
    expect(html).toContain(`Abrió Laura a las ${time(OPENED)}`);
    expect(html).not.toContain('$');
    expect(html).not.toContain('Fondo');
  });

  it('the float that stands is a resolution’s, and an unknown opener still says when', () => {
    const resolved = shift({
      resolution: {
        at: OPENED,
        by: LAURA,
        opening_float: 70000 as Centavos,
        counted_cash: null,
      },
    });
    expect(line(resolved, MANAGER, new Map())).toContain(
      `Fondo inicial $700.00 · turno abierto a las ${time(OPENED)}`,
    );
    expect(line(resolved, CASHIER, new Map())).toContain(`Turno abierto a las ${time(OPENED)}`);
  });
});
