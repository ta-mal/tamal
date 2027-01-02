import { useState } from 'react';
import type { Order } from '@tamal/api-client';
import { pickupClock } from '../../../local/pickupView';
import { S } from '../../../strings';
import { OrderCard } from './OrderCard';
import { readyAgeOf } from './readyAge';
import { dishSummary, takeoutKitchen } from './takeoutCard';

/**
 * The orders with no table (take-out, quick sales). The list shows the first two cards (CSS), one
 * row, so the tables stay in the first screen (#1300); a button in the head, which takes no row,
 * opens the rest in place and is there only past two.
 */
export function ElsewhereSection({
  elsewhere,
  shownCount,
  now,
  who,
  kitchenOptions,
  weightItems,
  timeZone,
  labelId,
  outDishes,
  onPick,
}: {
  elsewhere: readonly Order[];
  shownCount: number;
  now: number;
  who: (staffId: string) => string | null;
  kitchenOptions: Parameters<typeof takeoutKitchen>[2];
  weightItems: Parameters<typeof dishSummary>[1];
  timeZone: Parameters<typeof pickupClock>[1];
  labelId: string;
  /** #1903: the sent dishes of an order that have since run out (none while the menu is unread). */
  outDishes?: ((order: Order) => readonly string[]) | undefined;
  onPick: (order: Order) => void;
}) {
  const [all, setAll] = useState(false);
  return (
    <section
      className={`pos-area pos-elsewhere${elsewhere.length > 0 ? ' has-orders' : ''}${all ? ' is-all' : ''}`}
      aria-labelledby={labelId}
    >
      <div className="pos-area-head">
        <h3 id={labelId}>{S.pos.floor.elsewhere}</h3>
        {elsewhere.length > 0 && <span>{S.pos.floor.elsewhereCount(elsewhere.length)}</span>}
        {elsewhere.length > shownCount && (
          <button
            type="button"
            className="btn btn-outline pos-elsewhere-all"
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
          >
            {all ? S.pos.floor.elsewhereFewer : S.pos.floor.elsewhereAll(elsewhere.length)}
          </button>
        )}
      </div>
      {elsewhere.length === 0 ? (
        <p className="pos-detail-empty">{S.pos.floor.elsewhereEmpty}</p>
      ) : (
        <ul className="pos-card-list">
          {elsewhere.map((order, index) => (
            <li key={order.id} className={index >= shownCount ? 'is-folded' : undefined}>
              <OrderCard
                order={order}
                now={now}
                who={who}
                wait={takeoutKitchen(order, now, kitchenOptions)}
                readyAge={readyAgeOf([order], now, kitchenOptions)}
                summary={dishSummary(order, weightItems)}
                pickup={pickupClock(order, timeZone)}
                outDishes={outDishes?.(order)}
                onOpen={onPick}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
