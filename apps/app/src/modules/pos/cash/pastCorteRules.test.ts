import type { Centavos, ClosedShift, Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  mayOpenPastCortes,
  pastCorteRows,
  pastCortesStart,
  PAST_CORTES_DAYS,
} from './pastCorteRules';

const c = (n: number) => n as Centavos;

function closedRow(
  id: string,
  cashier: string,
  closedAt: string,
  counted: number | null = 50033,
): ClosedShift {
  return {
    shift: {
      id,
      location_id: 'loc',
      device_id: 'dev',
      business_date: closedAt.slice(0, 10),
      opened_at: '2026-12-26T15:00:00Z',
      opened_by: `staff-${cashier}`,
      opening_float: c(50000),
      status: 'closed',
      updated_at: closedAt,
      close: {
        at: closedAt,
        by: `staff-${cashier}`,
        counted_cash: c(50033),
        expected_cash: c(50000),
        difference: c(33),
        note: cashier === 'Marisol' ? 'Faltó un billete de $50' : null,
      },
    },
    cashier_name: cashier,
    expected_cash: c(50000),
    counted_cash: counted === null ? null : c(counted),
    difference: counted === null ? null : c(counted - 50000),
  };
}

describe('Cortes anteriores (#2000)', () => {
  it('opens for whoever opens and closes a drawer, and no one else', () => {
    const cashier: Permission[] = ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'];
    expect(mayOpenPastCortes(cashier)).toBe(true);
    expect(mayOpenPastCortes(['pos.sell', 'pos.kitchen'])).toBe(false);
    expect(mayOpenPastCortes(['reports.read', 'catalog.read'])).toBe(false);
  });

  it('lists the latest closed first, with the corte figures the server sent', () => {
    const rows = pastCorteRows([
      closedRow('a', 'Beto', '2026-12-27T04:01:00Z'),
      closedRow('b', 'Marisol', '2026-12-28T04:01:00Z', 49950),
      closedRow('c', 'Ana', '2026-12-27T04:01:00Z'),
    ]);
    expect(rows.map((r) => r.id)).toEqual(['b', 'a', 'c']);
    expect(rows[0]).toMatchObject({
      cashier: 'Marisol',
      openedAt: '2026-12-26T15:00:00Z',
      closedAt: '2026-12-28T04:01:00Z',
      expected: 50000,
      counted: 49950,
      difference: -50,
      note: 'Faltó un billete de $50',
    });
    expect(rows[1]?.note).toBeNull();
  });

  it('asks for 7 business days back from the server-clock business today', () => {
    expect(PAST_CORTES_DAYS).toBe(7);
    const mx = { timezone: 'America/Mexico_City', business_day_cutoff: '05:00:00' };
    // 2026-12-28 03:00 in Mexico City is still the business day of the 27th (cutoff 5:00)
    const now = Date.parse('2026-12-28T09:00:00Z');
    expect(pastCortesStart(mx, now)).toBe('2026-12-20');
    // with no location it reads the date and reaches one day further, never fewer than 7
    expect(pastCortesStart(null, now)).toBe('2026-12-20');
  });
});
