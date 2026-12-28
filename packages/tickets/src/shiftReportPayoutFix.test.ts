import { type CashMovement, centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1758 (proposed, recommended default "pago-sin-corregir"): a tip payout is never corrected; a
 * correction another tablet wrote of one is listed with the movements and says it does not count
 * (it is not in "Debía haber").
 */
const printed = (more: Partial<ShiftReport>): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 32, codePage: 'cp850' },
    ),
  ).join('\n');

const base = {
  shift_id: SAMPLE_SHIFT_REPORT.shift.id,
  reason_code: 'waiter_card_tips',
  created_at: '2026-12-01T21:00:00Z',
  created_by: 'c1',
  device_id: 'd1',
};
const payout: CashMovement = {
  ...base,
  id: 'm1',
  kind: 'tip_payout',
  amount: centavos(3683),
  from_staff_id: 'w1',
  covers_payment_ids: ['p1'],
};
const fix = (id: string, aim: string): CashMovement => ({
  ...base,
  id,
  kind: 'correction',
  amount: centavos(8000),
  corrects_id: aim,
});
const out: CashMovement = { ...base, id: 'm3', kind: 'cash_out', amount: centavos(2000) };

describe('a correction of a tip payout on the corte (#1758)', () => {
  it('says it does not count, under that correction only', () => {
    const text = printed({ cash_movements: [payout, fix('m2', 'm1'), out, fix('m4', 'm3')] });
    const flat = text.replace(/\s+/g, ' ');
    expect(flat.split('No cuenta: un pago de propinas no se corrige')).toHaveLength(2);
    const at = text.indexOf('No cuenta');
    expect(text.lastIndexOf('Corrección', at)).toBeGreaterThan(text.lastIndexOf('Propinas', at));
  });

  it('says it under a correction of that correction too', () => {
    const text = printed({ cash_movements: [payout, fix('m2', 'm1'), fix('m5', 'm2')] });
    const flat = text.replace(/\s+/g, ' ');
    expect(flat.split('No cuenta: un pago de propinas no se corrige')).toHaveLength(3);
  });

  it('says it under a correction the server marked, whose payout is another drawer’s', () => {
    const marked: CashMovement = { ...fix('m6', 'elsewhere'), flags: ['tip_amount_mismatch'] };
    const text = printed({ cash_movements: [out, marked] });
    expect(text).toContain('No cuenta');
  });

  it('says a correction of a movement not in this drawer does not count either (#1760)', () => {
    const text = printed({ cash_movements: [out, fix('m7', 'elsewhere')] });
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('No cuenta: corrige un movimiento que este cajón no tiene');
    expect(flat).not.toContain('un pago de propinas no se corrige');
  });

  it('reads a chain through a correction of a drop to the safe as counting (#1760)', () => {
    // the drops are printed apart; a correction of a drop's correction still corrects the drop
    const drop: CashMovement = {
      ...base,
      id: 'm8',
      kind: 'withdrawal',
      amount: centavos(50000),
      reason_code: 'safe_drop',
    };
    const text = printed({ cash_movements: [drop, fix('m9', 'm8'), fix('m10', 'm9')] });
    expect(text).not.toContain('No cuenta');
  });

  it('prints nothing more when no payout was corrected', () => {
    const text = printed({ cash_movements: [payout, out, fix('m4', 'm3')] });
    expect(text).not.toContain('No cuenta');
  });
});
