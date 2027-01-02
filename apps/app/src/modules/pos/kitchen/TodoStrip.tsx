import type { DishTotal } from './cocinaTally';
import { K } from './kitchenStrings';
import './kitchenTodo.css';

/**
 * TM-2306 (proposed, recommended default, waiter loop r162): "Por hacer: 18 × Gringa · 6 × Pastor",
 * one line in the pinned bar under the station chips. A long list scrolls sideways; it never
 * wraps into a second row that pushes the tickets down. Nothing to make: no strip.
 */
export function TodoStrip({ totals }: { totals: readonly DishTotal[] }) {
  if (totals.length === 0) return null;
  return (
    <div className="cocina-todo" data-testid="cocina-todo" role="group" aria-label={K.todo}>
      <span className="cocina-todo-label" aria-hidden="true">
        {K.todo}
      </span>
      <ul className="cocina-todo-list">
        {totals.map((total) => (
          <li key={total.name} className="cocina-todo-item">
            {K.todoOf(total.count, total.name)}
          </li>
        ))}
      </ul>
    </div>
  );
}
