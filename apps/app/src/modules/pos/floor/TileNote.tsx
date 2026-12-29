import type { Order } from '@tamal/api-client';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';

/**
 * #1883 "Nota de mesa" (proposed, recommended default): the table's note on its Mesas tile, one
 * short line with an icon, cut with "…" when long (the whole note is its tip and read aloud). A
 * table with two bills shows each note once. No note: nothing.
 */
export function TileNote({ orders }: { orders: readonly Pick<Order, 'note'>[] }) {
  const notes = [
    ...new Set(orders.map((order) => order.note?.trim() ?? '').filter((note) => note !== '')),
  ];
  if (notes.length === 0) return null;
  const note = notes.join(' · ');
  const tip = S.pos.orderScreen.tableNote.tip(note);
  return (
    <span className="pos-table-note" data-testid="tile-note" title={tip}>
      <Icon name="note" />
      <span aria-hidden="true">{note}</span>
      <span className="pos-sr">{tip}</span>
    </span>
  );
}
