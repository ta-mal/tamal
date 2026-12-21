import type { Order } from '@tamal/api-client';
import type { Floor } from '../../../local/queries';
import { TwoBillsBand } from '../floor/TwoBillsBand';
import { useJoinBills } from '../floor/useJoinBills';

/**
 * #1259: on the bill of a table that has more than one open bill, "Mesa 6 tiene 2 cuentas · Unir".
 * One tap joins the bills that fold freely and the screen follows the bill that stays; where a
 * PIN is needed it opens today's join sheet.
 */
export function OrderTwoBills({
  order,
  floor,
  onSheet,
  onJoined,
}: {
  order: Order;
  floor: Floor | null;
  onSheet: (sourceId: string) => void;
  onJoined: (survivorId: string) => void;
}) {
  const joiner = useJoinBills(onSheet, onJoined);
  const table =
    floor === null || order.table_id == null
      ? undefined
      : floor.areas.flatMap((area) => area.tables).find((each) => each.table.id === order.table_id);
  if (order.status !== 'open' || table === undefined || table.orders.length < 2) return null;
  return (
    <TwoBillsBand
      label={table.table.label}
      count={table.orders.length}
      {...joiner.bandOf(table.orders)}
      onJoin={() => {
        joiner.join(table.orders);
      }}
    />
  );
}
