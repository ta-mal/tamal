import type { VoidRow } from './voidRows';

/**
 * #1970: the void rows of a list (`<ol>` of the corte's "Cancelaciones" group or of "Ventas de
 * hoy"), each what and how much, then who took it off and who allowed it, then why. Styled by
 * the corte's cases (`cash.css`).
 */
export function VoidItems({ rows }: { rows: readonly VoidRow[] }) {
  return (
    <>
      {rows.map((row) => (
        <li key={row.key} className="corte-case" data-testid="corte-case" data-void-row>
          <div className="corte-case-what">
            <b>{row.title}</b>
            <span className="corte-case-amount">{row.amount}</span>
          </div>
          {row.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </li>
      ))}
    </>
  );
}
