import type { ClosedShift, Permission } from '@tamal/api-client';
import { businessToday } from '../../../local/orderDocs';
import type { DayRule } from '../../../local/storedLocation';

/**
 * #2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): Caja's "Cortes
 * anteriores", the closed shifts of the last days, to read a corte again and reprint it.
 *
 * The server decides whose (`GET /v1/closed-shifts`, `tamal_pos_core.past_cortes`): a manager gets
 * every closed shift of the location, a cashier only hers; this only says who sees the button.
 */

/** How many business days back the list reaches (`PAST_CORTES_DAYS` of `tamal_pos_core`). */
export const PAST_CORTES_DAYS = 7;

/** The button shows for whoever opens and closes a drawer (`pos.shift`), as the server answers. */
export function mayOpenPastCortes(held: readonly Permission[]): boolean {
  return held.includes('pos.shift');
}

/**
 * The first business date the list asks for: 7 days before the location's business today on the
 * server's clock (`serverNowMs`); with no readable location, 8 before the date, so a cutoff or a
 * time zone never leaves fewer than 7 days.
 */
export function pastCortesStart(location: DayRule | null, serverNowMs: number): string {
  const nowIso = new Date(serverNowMs).toISOString();
  const today = location === null ? null : businessToday(location, nowIso);
  const day = new Date(`${today ?? nowIso.slice(0, 10)}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - PAST_CORTES_DAYS - (today === null ? 1 : 0));
  return day.toISOString().slice(0, 10);
}

export interface PastCorteRow {
  id: string;
  cashier: string;
  openedAt: string;
  closedAt: string;
  /** The corte's own figures, the server's (`ClosedShift`), in centavos. */
  expected: number;
  counted: number | null;
  difference: number | null;
  /** Why the count is off, when the closer wrote it (`ShiftClose.note`, #1998). */
  note: string | null;
}

/** The rows of the list: the latest close first, then by id. */
export function pastCorteRows(rows: readonly ClosedShift[]): PastCorteRow[] {
  const shown = rows.flatMap((row): PastCorteRow[] => {
    const close = row.shift.close;
    if (close == null) return [];
    return [
      {
        id: row.shift.id,
        cashier: row.cashier_name,
        openedAt: row.shift.opened_at,
        closedAt: close.at,
        expected: row.expected_cash,
        counted: row.counted_cash ?? null,
        difference: row.difference ?? null,
        note: close.note ?? null,
      },
    ];
  });
  return shown.sort(
    (a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt) || (a.id < b.id ? -1 : 1),
  );
}
