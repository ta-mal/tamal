import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import type { OrderTarget } from '../useOrderActions';

/** The two ways in with no table: "Para llevar" and "Venta rápida". */
export function NewOrderButtons({ onOrder }: { onOrder: (target: OrderTarget) => void }) {
  return (
    <div className="pos-floor-new" role="group" aria-label={S.pos.floor.newOrder}>
      <button
        type="button"
        className="pos-new"
        onClick={() => {
          onOrder({ orderId: null, tableId: null, channel: 'takeout' });
        }}
      >
        <Icon name="bag" />
        {S.pos.floor.newTakeout}
      </button>
      <button
        type="button"
        className="pos-new"
        onClick={() => {
          onOrder({ orderId: null, tableId: null, channel: 'counter' });
        }}
      >
        <Icon name="bolt" />
        {S.pos.floor.newQuickSale}
      </button>
    </div>
  );
}
