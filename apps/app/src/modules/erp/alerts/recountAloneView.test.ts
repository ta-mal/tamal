import { centavos, type ClosedShift, type ShiftClose } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { aloneRows } from './recountAloneView';

// TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): Alertas lists for
// the owner each corte a manager counted again with her own PIN, no second manager there.
const MARISOL = '00000000-0000-4000-8000-000000000011';
const LUPE = '00000000-0000-4000-8000-000000000012';
const first: ShiftClose = {
  at: '2026-12-31T23:00:00Z',
  by: MARISOL,
  counted: [],
  counted_cash: centavos(5000),
  expected_cash: centavos(10000),
  difference: centavos(-5000),
};
const again = (approver: string): ShiftClose => ({
  ...first,
  at: '2026-12-31T23:05:00Z',
  counted_cash: centavos(10000),
  difference: centavos(0),
  recount_reason: 'Faltó un billete',
  authorized_by: approver,
});
const row = (id: string, recount: ShiftClose | null): ClosedShift => ({
  shift: {
    id,
    location_id: 'l1',
    device_id: 'd1',
    business_date: '2026-12-31',
    opened_at: '2026-12-31T20:00:00Z',
    opened_by: MARISOL,
    opening_float: centavos(10000),
    status: 'closed',
    updated_at: '2026-12-31T23:05:00Z',
    close: first,
    ...(recount === null
      ? {}
      : { recount: { device_id: 'd1', received_at: recount.at, close: recount } }),
  },
  cashier_name: 'Marisol',
  expected_cash: centavos(10000),
  counted_cash: centavos(recount === null ? 5000 : 10000),
  difference: centavos(recount === null ? -5000 : 0),
});

describe('Alertas: recounts without a second manager (TM-2264)', () => {
  it('lists only the cortes recounted by the closer with her own PIN, with her name', () => {
    const rows = aloneRows(
      [row('a', again(MARISOL)), row('b', again(LUPE)), row('c', null)],
      new Map([[MARISOL, 'Marisol']]),
    );
    expect(rows).toEqual([
      {
        key: 'a',
        line: 'Recontado sin segundo gerente · Marisol',
        detail: 'Turno de Marisol · 31/12/2026 · Primer conteo $50.00 · Nuevo conteo $100.00',
      },
    ]);
  });

  it('leaves out a self-allowed recount the count does not stand on (held, fixed, or only received)', () => {
    const stood = row('a', again(MARISOL));
    const held: ClosedShift = { ...stood, shift: { ...stood.shift, flags: ['sync_conflict'] } };
    const fixed: ClosedShift = {
      ...stood,
      shift: {
        ...stood.shift,
        resolution: {
          by: LUPE,
          at: '2027-01-01T10:00:00Z',
          counted_cash: centavos(7000),
          opening_float: centavos(10000),
        },
      },
    };
    const onlyReceived: ClosedShift = {
      ...stood,
      shift: {
        ...stood.shift,
        recount: null,
        received: [{ device_id: 'd1', received_at: first.at, close: again(MARISOL) }],
      },
    };
    expect(aloneRows([held, fixed, onlyReceived], new Map([[MARISOL, 'Marisol']]))).toEqual([]);
  });

  it('names the cashier when the staff names cannot be read', () => {
    const [only] = aloneRows([row('a', again(MARISOL))], new Map());
    expect(only?.line).toBe('Recontado sin segundo gerente · Marisol');
  });
});
