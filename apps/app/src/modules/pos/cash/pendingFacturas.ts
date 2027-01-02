import type { ApiClient, FacturaRequest, Permission, PinSession } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import { FACTURA_ES as F, TAX_REGIMES } from '../facturaStrings';

/**
 * #1904 (proposed, "nota-factura"): what Caja's "Facturas pendientes" reads and does. Only a
 * person who may reopen (owner, admin, manager) sees it. The list comes from the server with the
 * PIN session's client and is never kept on the tablet.
 */

/** The call that marks one done: the DEVICE token plus the manager's PIN session in the body. */
export type FacturaDoneCall = (id: string, session: PinSession) => Promise<FacturaRequest>;

export const mayReadFacturas = (permissions: readonly Permission[]): boolean =>
  permissions.includes('pos.reopen');

/** The pending requests of this location, oldest first; null when they could not be read. */
export async function readFacturas(
  api: Pick<ApiClient, 'call'>,
  locationId: string,
): Promise<FacturaRequest[] | null> {
  try {
    // TODO: #2336 follow next_cursor (bounded): a pending page may be short while more remain.
    const page = await api.call('listFacturaRequests', {
      query: { location_id: locationId, status: 'pending', limit: 200 },
    });
    return page.items.filter((row) => row.status === 'pending');
  } catch {
    return null;
  }
}

/** Marks one done. The rows without it, or null when the server did not take it (rows stay). */
export async function markDoneRow(
  call: FacturaDoneCall,
  session: PinSession,
  id: string,
  rows: readonly FacturaRequest[],
): Promise<FacturaRequest[] | null> {
  try {
    await call(id, session);
  } catch {
    return null;
  }
  return rows.filter((row) => row.id !== id);
}

/** "Mesa T1 · A-0012 · $369.75": whatever of the table, folio and total the server knows. */
export function facturaTitle(row: FacturaRequest): string {
  const parts = [
    row.table_label === null ? null : F.table(row.table_label),
    row.folio,
    row.total === null ? null : formatCentavos(row.total),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? F.unknownOrder : parts.join(' · ');
}

/** "CP 44100 · 601 General de Ley Personas Morales": only what the guest gave; null when none. */
export function facturaExtra(row: FacturaRequest): string | null {
  const label = TAX_REGIMES.find(([code]) => code === row.tax_regime)?.[1];
  const regime =
    row.tax_regime === null
      ? null
      : label === undefined
        ? row.tax_regime
        : `${row.tax_regime} ${label}`;
  const parts = [row.postal_code === null ? null : `CP ${row.postal_code}`, regime].filter(
    (part): part is string => part !== null,
  );
  return parts.length === 0 ? null : parts.join(' · ');
}
