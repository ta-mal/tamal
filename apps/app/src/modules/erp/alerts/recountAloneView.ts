import type { ClosedShift } from '@tamal/api-client';
import { firstCount, recountedAlone } from '@tamal/tickets';
import { formatCentavos } from '../../../strings';
import { ALERTS_ES as T } from './alertsStrings';

export interface AloneRow {
  key: string;
  /** "Recontado sin segundo gerente · Marisol": who counted again, as the corte says it. */
  line: string;
  /** Whose shift, which day, the first count and the new one. */
  detail: string;
}

/** "2026-12-31" as the cortes write a day: 31/12/2026. */
function day(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d ?? ''}/${m ?? ''}/${y ?? ''}`;
}

/**
 * TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): the rows of Alertas'
 * "Recontados sin segundo gerente": each closed shift with a recount its closer allowed with her
 * own PIN (the server kept it only because no other manager with a PIN was at the location),
 * the latest recount of each. `names` by staff id; without them the cashier's name stands in
 * when she is the closer, else "Sin nombre".
 */
export function aloneRows(
  rows: readonly ClosedShift[],
  names: ReadonlyMap<string, string>,
): AloneRow[] {
  return rows.flatMap((row) => {
    const alone = recountedAlone(row.shift);
    const last = alone[alone.length - 1];
    if (last === undefined) return [];
    const first = firstCount(row.shift);
    const who =
      names.get(last.by) ?? (last.by === row.shift.opened_by ? row.cashier_name : T.sinNombre);
    return [
      {
        key: row.shift.id,
        line: T.recontado(who),
        detail: T.recontadoDetalle(
          row.cashier_name,
          day(row.shift.business_date),
          formatCentavos(first?.counted_cash ?? 0),
          formatCentavos(last.counted_cash),
        ),
      },
    ];
  });
}
