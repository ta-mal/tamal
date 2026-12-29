import type { MenuItem } from '@tamal/api-client';
import { MONTHS, wall } from '../../local/kitchenMarks';

/**
 * #1967 (proposed, recommended default "agotados", waiter loop r88): the owner's list of dishes
 * that are out, in Menú ("Agotados (2)") and in Alertas ("Agotados ahora"). The mark already
 * carries who and when (`MenuItem.sold_out`, #1728): no new field.
 */

/** A dish is out when the server reads it so (`is_available` is as of the server's clock). */
export const isSoldOut = (item: MenuItem): boolean => item.is_available === false;

/** The dishes that are out, in the order given. */
export function soldOutOnly(items: readonly MenuItem[]): MenuItem[] {
  return items.filter(isSoldOut);
}

export function soldOutCount(items: readonly MenuItem[]): number {
  return soldOutOnly(items).length;
}

/**
 * "Agotado por Beto · 14:32": who and when, in the location's zone ("26 dic 21:04" for another
 * day). A mark from the back office has no person ("Agotado desde el administrador"); a person
 * this screen cannot name, or a mark with no clock, is left out.
 */
export function soldOutLine(
  item: Pick<MenuItem, 'sold_out'>,
  names: ReadonlyMap<string, string>,
  timeZone: string,
  nowMs: number,
): string {
  const mark = item.sold_out;
  let line = 'Agotado';
  if (mark != null) {
    if (mark.by == null) line += ' desde el administrador';
    else {
      const who = names.get(mark.by);
      if (who !== undefined) line += ` por ${who}`;
    }
  }
  const since = mark?.since == null ? Number.NaN : Date.parse(mark.since);
  if (Number.isNaN(since)) return line;
  const at = wall(since, timeZone);
  if (at.date === wall(nowMs, timeZone).date) return `${line} · ${at.time}`;
  const [, month = '01', day = '01'] = at.date.split('-');
  return `${line} · ${String(Number(day))} ${MONTHS[Number(month) - 1] ?? ''} ${at.time}`;
}
