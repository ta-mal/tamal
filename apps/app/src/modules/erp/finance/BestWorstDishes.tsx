import type { Dashboard } from '@tamal/api-client';
import { worstOnly } from './dishes';
import { pesos } from './summary';
import { DISHES_ES as T } from './summaryStrings';

const signedPesos = (c: number) => (c < 0 ? `−${pesos(-c)}` : pesos(c));

/**
 * "Mayor ganancia" and "Menor ganancia" (#1112, option B): two small cards, the dish that leaves the most
 * margin and the one that leaves the least, as the dashboard API ranks them. Either is hidden
 * when there is none. No loss red: these are not pesos lost.
 */
export function BestWorstDishes({ d }: { d: Dashboard }) {
  const star = d.top_items[0];
  const little = worstOnly(d.top_items, d.bottom_items)[0];
  if (star === undefined && little === undefined) return null;
  return (
    <div className="finance-dishes">
      {star !== undefined && (
        <section className="finance-dish card card-glass" aria-labelledby="dishes-star">
          <h2 id="dishes-star" className="finance-dish-title is-star">
            {T.star}
          </h2>
          <p className="finance-dish-name">{star.name}</p>
          <p className="finance-dish-why">
            {star.margin === null || star.margin === undefined
              ? T.sold(pesos(star.net_sales))
              : T.left(pesos(star.margin))}
          </p>
        </section>
      )}
      {little !== undefined && (
        <section className="finance-dish card card-glass" aria-labelledby="dishes-little">
          <h2 id="dishes-little" className="finance-dish-title is-little">
            {T.little}
          </h2>
          <p className="finance-dish-name">{little.name}</p>
          <p className="finance-dish-why">
            {little.margin === null || little.margin === undefined
              ? T.noRecipe
              : T.left(signedPesos(little.margin))}
          </p>
        </section>
      )}
    </div>
  );
}
