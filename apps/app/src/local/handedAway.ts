import type { Order } from '@tamal/api-client';
import { handOverEnds, holderAtClose } from './waiterSales';

/**
 * #1806 (proposed, recommended default "propina-quien-cobra", waiter loop r45): the tables a person
 * held and handed on that someone else holds now, for Mi turno's "Mesa 2 · propina: Pepe". A tip
 * is whoever held the table when the guest paid (`waiterAt`), so what is paid from now on is the
 * holder's; what was paid before stays hers. Read by the same verified hand-overs as the tips
 * (`countedHandOvers`, never `assigned_to`), so a hand-over the server marked and nobody vouched
 * for lists nothing, as it moves no tip. Cancelled orders and orders joined into another are left
 * out (no tip is paid on them any more). Oldest opened first, ties by id.
 */
export interface HandedAway {
  orderId: string;
  tableLabel: string | null;
  name: string | null;
  channel: Order['channel'];
  /** Who holds it now (by the counted hand-overs); null when that is nobody known. */
  holder: string | null;
}

export function handedAway(orders: readonly Order[], staffId: string): HandedAway[] {
  return orders
    .filter(
      (o) =>
        o.status !== 'cancelled' &&
        o.merged_into_order_id == null &&
        handOverEnds(o, staffId).gaveTo !== null &&
        holderAtClose(o) !== staffId,
    )
    .sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1))
    .map((o) => ({
      orderId: o.id,
      tableLabel: o.table_label ?? null,
      name: o.name ?? null,
      channel: o.channel,
      holder: holderAtClose(o),
    }));
}
