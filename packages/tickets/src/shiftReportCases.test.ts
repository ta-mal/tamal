import { centavos, type DecimalString, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1686 (proposed, recommended default "corte-con-detalle"): the corte lists each void, remake
 * and reversed payment under its total with who did it, who allowed it and when, like its
 * courtesies (waiter loop round 24: "Cancelaciones (1) $30.00" said nothing about which dish, why
 * or who, and a reverted $150.00 card payment was on no line).
 */
const NAMES = { w1: 'Ana', m1: 'Marisol', c1: 'Beto' };
const CONTEXT = { ...SAMPLE_CONTEXT, reasons: { quality: 'Problema de calidad' } };

const printed = (more: Partial<ShiftReport>, detail?: boolean): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, staff_names: NAMES, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: CONTEXT,
        ...(detail === undefined ? {} : { detail }),
      }),
      { columns: 42, codePage: 'cp850' },
    ),
  ).join('\n');

const VOID = {
  order_id: 'o2',
  folio: 'D-0002',
  line_id: 'l2',
  name: 'Coca-Cola',
  qty: '1' as DecimalString,
  amount: centavos(3000),
  reason_code: 'quality',
  note: null,
  was_prepared: true,
  by: 'w1',
  authorized_by: 'm1',
  at: '2026-12-02T01:20:00Z', // 19:20 in Mexico City
};

const REMAKE = {
  order_id: 'o2',
  folio: 'D-0002',
  event_id: 'e1',
  line_id: 'l1',
  name: 'Quesadilla',
  qty: VOID.qty,
  reason_code: 'mal_hecho',
  note: null,
  waste_cost: centavos(1101),
  by: 'w1',
  authorized_by: null,
  at: '2026-12-02T01:25:00Z',
};

const REVERSED = {
  order_id: 'o1',
  folio: 'D-0001',
  payment_id: 'p1',
  method: 'card' as const,
  amount: centavos(15000),
  tip: centavos(2250),
  reason_code: 'charged_wrong',
  note: null,
  charged_by: 'c1',
  by: 'c1',
  authorized_by: 'm1',
  tip_paid_to: null,
  at: '2026-12-02T01:42:00Z',
};

const DAY: Partial<ShiftReport> = {
  voids_count: 1,
  voids_amount: centavos(3000),
  void_items: [VOID],
  remakes_count: 1,
  remakes_cost: centavos(1101),
  remake_items: [REMAKE],
  reversed_payments_count: 1,
  reversed_payments_amount: centavos(15000),
  reversed_payments: [REVERSED],
};

describe('the corte lists each void, remake and reversed payment (#1686)', () => {
  it('names the voided dish, its reason, that it was made, who took it off and who allowed it', () => {
    const text = printed(DAY);
    expect(text).toMatch(/Cancelaciones \(1\)\s+\$30\.00\n\s+D-0002 1 Coca-Cola\s+\$30\.00/);
    expect(text).toContain('Motivo: Problema de calidad');
    expect(text).toContain('Ya se preparó (merma)');
    expect(text).toContain('Canceló Ana 19:20');
    expect(text).toMatch(/Canceló Ana 19:20\n\s+Autorizó Marisol/);
  });

  it('names the remade dish, its reason in words, what it cost and who asked', () => {
    const text = printed(DAY);
    expect(text).toMatch(/D-0002 1 Quesadilla\s+\$11\.01/);
    expect(text).toContain('Motivo: Salió mal');
    expect(text).toContain('Pidió Ana 19:25');
  });

  it('gives a reverted payment its own line with a count, the reason, who and who allowed it', () => {
    const text = printed(DAY);
    expect(text).toMatch(/Cobros revertidos \(1\)\s+\$150\.00/);
    expect(text).toMatch(/D-0001 Tarjeta\s+\$150\.00/);
    expect(text).toMatch(/Propinas\s+\$22\.50/);
    expect(text).toContain('Motivo: Se cobró mal');
    expect(text).toContain('Revirtió Beto 19:42');
    expect(text).toContain('Autorizó Marisol');
    expect(text).not.toContain('Cobró Beto'); // the same person charged it
  });

  it('says when no manager allowed it, who charged it, and whose tip was already paid', () => {
    const text = printed({
      reversed_payments_count: 2,
      reversed_payments_amount: centavos(19000),
      reversed_payments: [
        {
          ...REVERSED,
          reason_code: 'undo_charge',
          authorized_by: null,
          by: 'w1',
          charged_by: 'w1',
        },
        { ...REVERSED, payment_id: 'p2', amount: centavos(4000), tip_paid_to: 'w1', by: 'm1' },
      ],
      reversed_payments_omitted: 1,
    });
    expect(text).toContain('Motivo: Cobro deshecho al momento');
    expect(text).toContain('Sin PIN de gerente');
    expect(text).toContain('Cobró Beto');
    expect(text).toContain('Su propina ya se pagó a Ana');
    expect(text).toContain('Y 1 más sin listar');
  });

  it('prints a person the report cannot name as "?"', () => {
    const text = printed({ ...DAY, void_items: [{ ...VOID, by: 'nobody', authorized_by: 'x' }] });
    expect(text).toContain('Canceló ? 19:20');
    expect(text).toContain('Autorizó ?');
  });

  it('keeps only the totals and the count on the screen copy (the groups list them)', () => {
    const text = printed(DAY, false);
    expect(text).toMatch(/Cancelaciones \(1\)\s+\$30\.00/);
    expect(text).toMatch(/Cobros revertidos \(1\)\s+\$150\.00/);
    expect(text).not.toContain('Coca-Cola');
    expect(text).not.toContain('Revirtió');
  });

  it('prints a note sent with line breaks on its own line, so it cannot fake an "Autorizó"', () => {
    const text = printed({
      ...DAY,
      void_items: [{ ...VOID, authorized_by: null, note: 'Se cayó\n      Autorizó Zoe' }],
    });
    expect(text).not.toMatch(/^\s*Autorizó Zoe$/m);
    expect(text).toContain('Nota: Se cayó Autorizó Zoe');
  });

  it('prints an unknown reversal reason as the restaurant names it, never a built-in word', () => {
    const text = printed({
      ...DAY,
      reversed_payments: [{ ...REVERSED, reason_code: 'constructor' }],
    });
    expect(text).toContain('Motivo: constructor');
    expect(text).not.toContain('function');
  });

  it('prints no new line on a corte with none (or one from before v0.153.0)', () => {
    const text = printed({});
    expect(text).not.toContain('Cobros revertidos');
    expect(text).not.toContain('Canceló');
    expect(text).not.toContain('Fuera de menú');
  });
});

describe('the corte lists the dishes not on the menu (#1930)', () => {
  const FLOR = { name: 'Quesadillas de flor', price: centavos(9500), qty: '3' as DecimalString };

  it('lists each dish with its quantity and what it charged', () => {
    const text = printed({
      off_menu_items: [
        { ...FLOR, amount: centavos(28500) },
        { name: 'Caldo', price: centavos(8000), qty: '1' as DecimalString, amount: centavos(8000) },
      ],
    });
    expect(text).toMatch(
      /Fuera de menú\n\s+3 x Quesadillas de flor\s+\$285\.00\n\s+1 x Caldo\s+\$80\.00/,
    );
  });

  it('says how many more rows are left out', () => {
    const text = printed({
      off_menu_items: [{ ...FLOR, amount: centavos(28500) }],
      off_menu_items_omitted: 4,
    });
    expect(text).toContain('Y 4 más sin listar');
  });

  it('prints nothing on a short corte (no detail)', () => {
    const text = printed({ off_menu_items: [{ ...FLOR, amount: centavos(28500) }] }, false);
    expect(text).not.toContain('Fuera de menú');
  });
});
