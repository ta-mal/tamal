import type { MenuItem } from '@tamal/api-client';
import { soldOutMeta } from '../../../local/kitchenMarks';
import { KS } from '../../pos/kitchen/soldOutStrings';
import type { PosContextValue } from '../../pos/PosContext';

/**
 * TM-2289 (proposed, recommended default "agotar-desde-alerta", blind loop r158): what Alertas
 * needs to take dishes off sale and to read who did, the way Cocina does.
 */

/**
 * Who may mark a dish agotado from here: a PIN session that holds `pos.sold_out`, as Cocina's
 * "Agotar" asks (the server checks it again on every mark). No button shows for anyone else, and
 * none on the manager's browser, which holds no local database.
 */
export function maySoldOut(
  pos: Pick<PosContextValue, 'permissions' | 'pinSession'> | null,
): boolean {
  return pos?.pinSession !== undefined && pos.permissions.includes('pos.sold_out');
}

/** "Marisol · 22:21 · por hoy", as Cocina's Agotados rows say it, from the server's own read. */
export function soldOutRowMeta(
  item: Pick<MenuItem, 'sold_out'>,
  names: ReadonlyMap<string, string>,
  timeZone: string,
  nowMs: number,
): string {
  const mark = item.sold_out ?? undefined;
  return soldOutMeta(
    mark === undefined ? {} : { soldOut: mark },
    { names, timeZone, cutoff: '' },
    nowMs,
    { day: KS.metaDay, kept: KS.metaKept, join: KS.meta },
  );
}
