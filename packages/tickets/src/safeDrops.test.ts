import { type CashMovement, centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAFE_DROP_REASON, shiftReportTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';

/**
 * #1656 (proposed, "retiro-fuerte"): the corte prints the drops to the safe in their own section,
 * "RETIROS A CAJA FUERTE", with the report's total, never among the bank deposits and other cash
 * outs; a drop of more than the drawer held is flagged with the report's amount.
 */
const SHIFT = SAMPLE_SHIFT_REPORT.shift.id;
const BETO = Object.keys(SAMPLE_SHIFT_REPORT.staff_names)[0] ?? '';

function move(n: number, fields: Partial<CashMovement>): CashMovement {
  return {
    id: `00000000-0000-0000-0000-0000165600${String(n).padStart(2, '0')}`,
    shift_id: SHIFT,
    device_id: SAMPLE_SHIFT_REPORT.shift.device_id,
    kind: 'withdrawal',
    amount: centavos(100000),
    reason_code: SAFE_DROP_REASON,
    created_at: '2026-12-01T19:05:00Z',
    created_by: BETO,
    ...fields,
  };
}

const DEPOSIT = move(1, {
  kind: 'cash_out',
  amount: centavos(20000),
  reason_code: 'bank_deposit',
  created_at: '2026-12-01T18:00:00Z',
});
const DROP = move(2, {});
const TYPO = move(3, { amount: centavos(300000), created_at: '2026-12-01T20:00:00Z' });
const FIX = move(4, {
  kind: 'correction',
  amount: centavos(250000),
  corrects_id: TYPO.id,
  note: 'Eran 500',
  created_at: '2026-12-01T20:01:00Z',
});

function printed(report: ShiftReport): string {
  const ticket = shiftReportTicket({
    report,
    printedAt: '2026-12-01T23:30:00Z',
    context: { ...SAMPLE_CONTEXT, reasons: { bank_deposit: 'Depósito al banco' } },
  });
  return ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
}

function section(text: string, title: string): string {
  const start = text.indexOf(title);
  if (start < 0) return '';
  const rest = text.slice(start + title.length);
  const next = rest.search(/\n[A-ZÁÉÍÓÚÑ ]{8,}\n/);
  // a long line wraps on paper: read it as one line of words
  return (next < 0 ? rest : rest.slice(0, next)).replace(/\s+/g, ' ');
}

describe('the corte lists the drops to the safe apart (#1656)', () => {
  const report: ShiftReport = {
    ...SAMPLE_SHIFT_REPORT,
    cash_movements: [DEPOSIT, DROP, TYPO, FIX],
    safe_drops: centavos(150000),
    safe_drops_over: centavos(0),
  };

  it('prints the drops and their total in their own section', () => {
    const drops = section(printed(report), 'RETIROS A CAJA FUERTE');
    expect(drops).toMatch(/Retiro +\$1,000\.00/);
    expect(drops).toMatch(/Retiro +\$3,000\.00/);
    // review R1: a correction reads as its effect on the drops, so the lines add up to the total
    expect(drops).toMatch(/Corrección +-\$2,500\.00 Nota: Eran 500/);
    expect(drops).toMatch(/Total a caja fuerte +\$1,500\.00/);
    expect(drops).toMatch(/No es un gasto\./);
    expect(drops).not.toMatch(/Depósito al banco/);
    expect(drops).not.toMatch(/bajo cero/);
  });

  it('keeps bank deposits and other cash outs in the movements, without the drops', () => {
    const moves = section(printed(report), 'MOVIMIENTOS DE EFECTIVO');
    expect(moves).toMatch(/Salida Depósito al banco +\$200\.00/);
    expect(moves).not.toMatch(/caja fuerte/);
    expect(moves).not.toMatch(/\$1,000\.00|\$2,500\.00/);
  });

  it('flags a drawer below zero with the report’s amount, blaming no one movement', () => {
    const over = printed({ ...report, safe_drops_over: centavos(50000) });
    expect(section(over, 'RETIROS A CAJA FUERTE')).toMatch(
      /El efectivo esperado quedó \$500\.00 bajo cero: salió más efectivo del que había\. Revisa los retiros y las salidas\./,
    );
  });

  it('prints no section on a corte with no drop', () => {
    const none = printed({ ...report, cash_movements: [DEPOSIT], safe_drops: centavos(0) });
    expect(none).not.toMatch(/RETIROS A CAJA FUERTE/);
    expect(section(none, 'MOVIMIENTOS DE EFECTIVO')).toMatch(/Depósito al banco/);
  });
});
