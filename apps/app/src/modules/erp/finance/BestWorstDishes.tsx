import type { Dashboard, ItemPerformance } from '@tamal/api-client';
import { isLowMargin, unitsText, whyText, wholePesos, worstOnly } from './dishes';
import { DISHES_ES as T } from './summaryStrings';

/**
 * "Tu estrella" and "Deja poco" (#1112): the five dishes that leave the most margin and the ones
 * that leave the least, as the dashboard API ranks them. Either list is hidden when empty. No loss
 * red: these are not pesos lost; a low margin uses the amber "Revisa".
 */
export function BestWorstDishes({ d }: { d: Dashboard }) {
  const [star, ...rest] = d.top_items;
  const little = worstOnly(d.top_items, d.bottom_items);
  if (star === undefined && little.length === 0) return null;
  return (
    <div className="finance-dishes">
      {star !== undefined && (
        <section className="finance-dish-block card card-glass" aria-labelledby="dishes-star">
          <h2 id="dishes-star" className="finance-dish-title">
            {T.star}
          </h2>
          <div className="finance-star">
            <p className="finance-star-name">{star.name}</p>
            <Numbers item={star} />
          </div>
          {rest.length > 0 && (
            <ul className="finance-dish-list">
              {rest.map((i) => (
                <li key={i.menu_item_id}>
                  <span className="finance-dish-name">{i.name}</span>
                  <Numbers item={i} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {little.length > 0 && (
        <section className="finance-dish-block card card-glass" aria-labelledby="dishes-little">
          <h2 id="dishes-little" className="finance-dish-title">
            {T.little}
          </h2>
          <ul className="finance-dish-list">
            {little.map((i) => (
              <li key={i.menu_item_id}>
                <span className="finance-dish-name">{i.name}</span>
                <span className="finance-dish-why">
                  {whyText(i)}
                  {isLowMargin(i) && <span className="finance-review"> · {T.review}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Numbers({ item }: { item: ItemPerformance }) {
  const margin = item.margin === null || item.margin === undefined ? '—' : wholePesos(item.margin);
  return (
    <span className="finance-dish-numbers mono">
      <span>{T.units(unitsText(item.units))}</span>
      <span>
        {T.sales} {wholePesos(item.net_sales)}
      </span>
      <span>
        {T.margin} {margin}
      </span>
    </span>
  );
}
