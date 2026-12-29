import { useState } from 'react';
import { formatCentavos } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../floor.css';
import { TODAY_ES as T } from './todayStrings';
import type { DishesView, DishRow } from './dishesView';

function Dishes({ rows, testId }: { rows: readonly DishRow[]; testId: string }) {
  return (
    <ol className="today-dishes" data-testid={testId}>
      {rows.map((d) => (
        <li key={d.id} data-item-id={d.id}>
          <span className="today-name">{d.name}</span>
          <span className="today-amount">{formatCentavos(d.amount)}</span>
          <span className="today-waiter-line">{d.units}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * #1859 (proposed, recommended default "mas-vendido"; waiter loop r59; design 08 section 5.12):
 * "Lo más vendido hoy" under "Por mesero": the server's first five dishes with their units and
 * money, 0 taps to read; "Ver todos (N)" opens the whole list in 1 tap. When refunds took
 * something out, it says how much, so the dishes add up to "Vendido". `view` null: the server's
 * answer for the dishes did not come (the rest of the screen still shows).
 */
export function TopDishes({ view }: { view: DishesView | null }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="today-block" aria-labelledby="today-dishes">
      <h3 id="today-dishes">{T.topTitle}</h3>
      {view === null ? (
        <p className="today-note">{T.dishesFailed}</p>
      ) : view.all.length === 0 ? (
        // every dish sold so far given back: "Vendido" is not zero, so say why the list is
        <p className="today-note" data-testid="today-no-dishes">
          {view.refunds > 0 ? T.refundsOut(formatCentavos(view.refunds)) : T.noDishes}
        </p>
      ) : (
        <>
          <Dishes rows={view.top} testId="today-top-dishes" />
          {view.refunds > 0 && (
            <p className="today-note" data-testid="today-refunds-out">
              {T.refundsOut(formatCentavos(view.refunds))}
            </p>
          )}
          {view.more > 0 && (
            <button
              type="button"
              className="btn btn-outline btn-pos"
              onClick={() => {
                setOpen(true);
              }}
            >
              {T.seeAll(view.all.length)}
            </button>
          )}
        </>
      )}
      {open && view !== null && (
        <Sheet
          title={T.topTitle}
          onClose={() => {
            setOpen(false);
          }}
        >
          <Dishes rows={view.all} testId="today-all-dishes" />
          <p className="today-note" data-testid="today-dishes-sum">
            {T.dishesSum(formatCentavos(view.sum))}
          </p>
          {view.refunds > 0 && (
            <p className="today-note">{T.refundsOut(formatCentavos(view.refunds))}</p>
          )}
        </Sheet>
      )}
    </section>
  );
}
