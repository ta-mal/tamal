import type { Alert } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import { TODAY_ES as T } from './todayStrings';

/**
 * #1998 (proposed, recommended default "falta-motivo"): the drawers that closed short or over on
 * the business day "Ventas de hoy" shows, from the `cash_difference` alerts the server raises
 * (`GET /v1/alerts?kind=cash_difference`, `data` in contract section 6).
 */
export interface CashDifferenceRow {
  id: string;
  name: string;
  /** Centavos; below 0 when the drawer was short. */
  difference: number;
  note: string | null;
}

interface CashData {
  business_date?: string;
  staff_name?: string;
  difference?: number;
  note?: string | null;
}

/** The alerts of that business day, as rows; the day is the one the sales report answered. */
export function cashDifferenceRows(alerts: readonly Alert[], day: string): CashDifferenceRow[] {
  return alerts.flatMap((alert) => {
    if (alert.kind !== 'cash_difference') return [];
    const data = (alert.data ?? {}) as CashData;
    if (data.business_date !== day || typeof data.difference !== 'number') return [];
    const note = data.note?.trim() ?? '';
    return [
      {
        id: alert.id,
        name: data.staff_name ?? '',
        difference: data.difference,
        note: note === '' ? null : note,
      },
    ];
  });
}

/** "Caja de Mariana · Falta $50.00 · Cambio mal dado" (no reason: "Sin motivo"). */
export function cashDifferenceLine(row: CashDifferenceRow): string {
  return T.cashLine(
    row.name,
    row.difference > 0,
    formatCentavos(Math.abs(row.difference)),
    row.note,
  );
}

/**
 * Reads them for the day; a failed read answers none, so the sales part of the screen never
 * breaks because of it.
 */
export async function cashDifferencesFor(
  read: (query: {
    kind: 'cash_difference';
    location_id: string;
    limit: number;
  }) => Promise<{ items: Alert[] }>,
  locationId: string,
  day: string,
): Promise<CashDifferenceRow[]> {
  try {
    const page = await read({ kind: 'cash_difference', location_id: locationId, limit: 100 });
    return cashDifferenceRows(page.items, day);
  } catch {
    return [];
  }
}
