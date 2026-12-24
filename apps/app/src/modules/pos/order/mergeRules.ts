import type { Order } from '@tamal/api-client';
import type { Floor } from '../../../local/queries';

/** Every other open order of the location, the table's ones first: where this one can go. */
export function candidates(order: Order, floor: Floor): Order[] {
  const all = [
    ...floor.areas.flatMap((a) => a.tables.flatMap((t) => t.orders)),
    ...floor.elsewhere,
  ];
  return all.filter(
    (each) =>
      each.id !== order.id &&
      each.location_id === order.location_id &&
      each.split_mode !== 'by_item' &&
      each.split_mode !== 'by_seat',
  );
}
