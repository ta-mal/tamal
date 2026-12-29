import type { Alert } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { alertsAt, tell } from './alerts';
import { ALERTS_ES as T } from './alertsStrings';

const cash = (difference: number, note: string | null, more: Partial<Alert> = {}): Alert =>
  ({
    id: 'cash',
    kind: 'cash_difference',
    status: 'open',
    location_id: 'centro',
    subject_kind: 'shift',
    subject_id: 'shift-1',
    title_es: 'no se lee',
    body_es: 'no se lee',
    data: {
      shift_id: 'shift-1',
      business_date: '2026-12-27',
      closed_at: '2026-12-28T05:10:00Z',
      staff_id: 'staff-1',
      staff_name: 'Mariana',
      counted_cash: 105000,
      expected_cash: 105000 - difference,
      difference,
      note,
    },
    ...more,
  }) as Alert;

describe('the cash difference alert (#1998)', () => {
  it('reads "Caja de Mariana: falta $50.00 · Cambio mal dado"', () => {
    const told = tell(cash(-5000, 'Cambio mal dado'));
    expect(told.title).toBe('Caja de Mariana');
    expect(told.lead).toBe('falta $50.00 · Cambio mal dado');
    expect(`${told.title}: ${told.lead}`).toBe('Caja de Mariana: falta $50.00 · Cambio mal dado');
    expect(told.list).toBeNull();
  });

  it('says "Sin motivo" when the cashier gave none', () => {
    expect(tell(cash(-5000, null)).lead).toBe('falta $50.00 · Sin motivo');
    expect(tell(cash(-5000, '  ')).lead).toBe('falta $50.00 · Sin motivo');
  });

  it('says "sobra" for a surplus', () => {
    expect(tell(cash(2500, 'Pago sin registrar')).lead).toBe('sobra $25.00 · Pago sin registrar');
  });

  it('has a name for its kind and no "open" button text of its own', () => {
    expect(T.tipo.cash_difference).toBe('Diferencia de caja');
    expect('cash_difference' in T.abrir).toBe(false);
  });

  it('lists with the other alerts, its own branch only, first', () => {
    const low = {
      id: 'low',
      kind: 'low_stock',
      status: 'open',
      location_id: 'centro',
      subject_id: 'x',
      data: { name: 'Aguacate', base_unit: 'g', on_hand: '1', min_qty: '4000' },
    } as unknown as Alert;
    const there = cash(-5000, null, { id: 'there', location_id: 'polanco' });
    expect(alertsAt([low, cash(-5000, null), there], 'centro').map((a) => a.id)).toEqual([
      'cash',
      'low',
    ]);
  });
});
