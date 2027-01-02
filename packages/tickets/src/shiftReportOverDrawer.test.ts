import { type CashMovement, centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { shiftReportTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';

/**
 * TM-2278 (proposed, "salida-aviso"): a Salida of more than the drawer held is marked under its
 * line on the corte (`over_drawer_cash_outs`), with how far "Debía haber" is below zero, as
 * Retiro's drops are (#1656); a Salida the report does not name is not.
 */
const SHIFT = SAMPLE_SHIFT_REPORT.shift.id;
const BETO = Object.keys(SAMPLE_SHIFT_REPORT.staff_names)[0] ?? '';

function out(n: number, amount: number): CashMovement {
  return {
    id: `00000000-0000-0000-0000-0000227800${String(n).padStart(2, '0')}`,
    shift_id: SHIFT,
    device_id: SAMPLE_SHIFT_REPORT.shift.device_id,
    kind: 'cash_out',
    amount: centavos(amount),
    reason_code: 'supplies',
    created_at: `2026-12-01T19:0${String(n)}:00Z`,
    created_by: BETO,
  };
}

const ICE = out(1, 5000);
const TYPO = out(2, 90000);

function printed(report: ShiftReport): string {
  const ticket = shiftReportTicket({
    report,
    printedAt: '2026-12-01T23:30:00Z',
    context: { ...SAMPLE_CONTEXT, reasons: { supplies: 'Compra de insumos' } },
  });
  return ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' }))
    .join('\n')
    .replace(/\s+/g, ' ');
}

const MARK =
  'Revisa esta salida: sin ella el efectivo esperado no quedaría bajo cero (quedó $400.00 bajo cero).';

describe('the corte marks a Salida of more than the drawer held (TM-2278)', () => {
  it('marks the Salida the report names, under its own line, and not the small one', () => {
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      cash_movements: [ICE, TYPO],
      expected_cash: centavos(-40000),
      over_drawer_cash_outs: [TYPO.id],
    });
    expect(text).toContain(MARK);
    // under the $900.00 line, not the $50.00 one
    expect(text.indexOf(MARK)).toBeGreaterThan(text.indexOf('$900.00'));
    expect(text.split(MARK)).toHaveLength(2);
    expect(text.indexOf('$50.00')).toBeLessThan(text.indexOf('$900.00'));
  });

  it('marks nothing when the report names no Salida (an older server sends none)', () => {
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      cash_movements: [ICE, TYPO],
      expected_cash: centavos(-40000),
    });
    expect(text).not.toContain('Revisa esta salida');
  });
});
