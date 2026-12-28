import { readFileSync } from 'node:fs';
import type { CashMovement, Order, Shift } from '@tamal/api-client';
import { composeTicket, previewProfile, ticketToText } from '@tamal/escpos';
import { SAMPLE_CONTEXT } from '@tamal/tickets/samples';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localShiftReport, shiftReportLines } from '../local/shiftReport';
import { createPrintQueue } from './jobQueue';
import type { PrintDriver, PrintJob } from './queue';
import { printShiftReport } from './shiftPrint';

/**
 * #1822 (proposed, "mesas-abiertas"): the paper corte says what the screen says about round 50:
 * the open tables, "Cobros a cuenta de mesas abiertas", "Venta neta" less the refund and the
 * rows that add up, from the same corte the tablet works out (`localShiftReport` on the shared
 * vector `round_50_open_tables`) and the same ticket function.
 */
interface Case {
  name: string;
  shift_id: string;
  shifts: Shift[];
  orders: Order[];
  cash_movements: CashMovement[];
  names: Record<string, string>;
  closed_weekdays: number[];
}

const FILE = new URL(
  '../../../../packages/api-contracts/vectors/shift_report.json',
  import.meta.url,
);
const { cases } = JSON.parse(readFileSync(FILE, 'utf8')) as { cases: Case[] };

function round50() {
  const each = cases.find((c) => c.name === 'round_50_open_tables');
  if (each === undefined) throw new Error('round_50_open_tables is not in the vectors');
  const shift = each.shifts.find((s) => s.id === each.shift_id);
  if (shift === undefined) throw new Error('no shift');
  return localShiftReport({
    shift,
    shifts: each.shifts,
    orders: each.orders,
    movements: each.cash_movements,
    names: each.names,
    locationName: 'Centro',
    closedWeekdays: each.closed_weekdays,
  });
}

/** The lines from `from` up to (not with) the next rule. */
function section(lines: readonly string[], from: string): string[] {
  const start = lines.findIndex((l) => l.startsWith(from));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && /^-+$/.test(l));
  return lines.slice(start, end < 0 ? undefined : end);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the paper corte matches the screen (#1822)', () => {
  it('prints the same open tables, sales and cuadre the screen shows', async () => {
    const report = round50();
    const now = '2026-12-01T20:30:00Z';
    const screen = shiftReportLines(report, SAMPLE_CONTEXT, now, false);
    const seen: PrintJob[] = [];
    const driver: PrintDriver = {
      print: (job) => {
        seen.push(job);
        return Promise.resolve({ ok: true });
      },
    };
    const data: Record<string, string> = {};
    const queue = createPrintQueue({
      driver: () => driver,
      store: { get: (k) => data[k] ?? null, set: (k, v) => void (data[k] = v) },
    });
    printShiftReport(queue, {
      shiftId: report.shift.id,
      report,
      context: SAMPLE_CONTEXT,
      nowIso: now,
    });
    await vi.advanceTimersByTimeAsync(0);
    const ticket = seen[0]?.ticket;
    if (ticket === undefined) throw new Error('nothing printed');
    const paper = ticketToText(composeTicket(ticket, previewProfile(58)));

    const open = section(screen, 'Mesas abiertas');
    expect(open[0]).toBe('Mesas abiertas: 4 · $630.00');
    expect(open.join('\n')).toMatch(/Mesa 5\s+\$365\.00/);
    expect(section(paper, 'Mesas abiertas')).toEqual(open);

    const sales = section(screen, 'VENTAS').slice(0, 4);
    expect(sales.join('\n')).toMatch(/Venta neta \(con IVA\)\s+\$90\.00/);
    expect(section(paper, 'VENTAS').slice(0, 4)).toEqual(sales);

    const tie = section(screen, 'CUADRE DE COBROS');
    expect(tie.join('\n')).toMatch(/Cobros a cuenta de mesas\s/);
    expect(tie.join('\n')).toMatch(/Total cobrado neto\s+\$332\.50/);
    expect(tie.join('\n')).not.toContain('otros cortes');
    expect(section(paper, 'CUADRE DE COBROS')).toEqual(tie);
  });
});
