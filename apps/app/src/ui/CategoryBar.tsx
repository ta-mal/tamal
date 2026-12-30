import { useState } from 'react';
import { formatCentavos } from '../strings';
import './category.css';
import { GrowBar } from './GrowBar';
import { shares } from './shares';

export interface CategoryPart {
  id: string;
  name: string;
  /** Integer centavos. */
  value: number;
  color: string;
}

/** A total and what it is made of: the whole bar is the total. */
export function CategoryBar({
  title,
  label,
  parts,
  only,
  legend = true,
}: {
  title: string;
  /** What the parts are, for a screen reader. */
  label: string;
  /** Always in the same order. One worth 0 is not named, and its part shrinks away. */
  parts: readonly CategoryPart[];
  /** The category that was picked: the others stay in the bar, faded. */
  only?: string | undefined;
  /** False when the rows under the bar already say each part, with its colour. */
  legend?: boolean;
}) {
  // it grows calmly the first time and answers a filter quickly
  const [grown, setGrown] = useState(false);
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  const percents = shares(parts.map((p) => p.value));
  const dim = (id: string) => only !== undefined && id !== only;
  return (
    <div className="category-bar">
      <div>
        <h3>{title}</h3>
        <strong>{formatCentavos(total)}</strong>
      </div>
      {total > 0 && (
        <div
          className={grown ? 'is-grown' : ''}
          onTransitionEnd={() => {
            setGrown(true);
          }}
        >
          <GrowBar parts={parts.map((p) => ({ ...p, dim: dim(p.id) }))} max={total} />
          {legend && (
            <ul aria-label={label}>
              {parts.map(
                (p, at) =>
                  p.value > 0 && (
                    <li key={p.id} className={dim(p.id) ? 'is-dim' : ''}>
                      <span>
                        <i style={{ background: p.color }} aria-hidden="true" />
                        {p.name}
                      </span>
                      <b>{formatCentavos(p.value)}</b>
                      <small>{percents[at]}</small>
                    </li>
                  ),
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
