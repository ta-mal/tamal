import { S } from '../../../strings';
import { countChoices } from './unitNote';

/**
 * #1865 (proposed): under the note chips of a dish with more than one unit, after a chip is
 * tapped: "¿A cuántos? 1 · 2 · 3 (todos)". All of them is preselected; one tap on a number says
 * how many the note is for.
 */
export function UnitRow({ units, onPick }: { units: number; onPick: (count: number) => void }) {
  return (
    <div className="pos-quick pos-units" role="group" aria-label={S.pos.item.howMany}>
      <span className="pos-label">{S.pos.item.howMany}</span>
      {countChoices(units).map((count) => {
        const all = count === units;
        return (
          <button
            key={count}
            type="button"
            className="pos-chip"
            aria-pressed={all}
            onClick={() => {
              onPick(count);
            }}
          >
            {all ? S.pos.item.howManyAll(count) : String(count)}
          </button>
        );
      })}
    </div>
  );
}
