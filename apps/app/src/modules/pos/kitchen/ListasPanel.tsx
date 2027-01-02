import { type KitchenLineView, minutesSince } from '../../../local/kitchenDocs';
import type { ReadyTicketView } from '../../../local/kitchenListas';
import { kitchenTitle } from '../orders';
import { K } from './kitchenStrings';

interface ListasPanelProps {
  rows: readonly ReadyTicketView[];
  now: number;
  /** TM-2350: the station's own name ("Barra"): the recall reads "Volver a barra". */
  stationName: string;
  /** Keys being sent back right now: their button waits. */
  recalling: ReadonlySet<string>;
  onRecall: (row: ReadyTicketView) => void;
  /** #1712: "Volver" on one dish of a row: only that dish goes back to Cocina. */
  onRecallDish: (row: ReadyTicketView, line: KitchenLineView) => void;
  onClose: () => void;
}

/**
 * #1658 (proposed, recommended default, waiter loop r20): Cocina's "Listas". The station's
 * tickets marked "Listo" in the last 15 minutes, newest first, greyed, each with when it was
 * marked ("lista hace 2 min") and "Volver a cocina", which puts it back among the pending ones.
 */
export function ListasPanel({
  rows,
  now,
  stationName,
  recalling,
  onRecall,
  onRecallDish,
  onClose,
}: ListasPanelProps) {
  return (
    <section className="cocina-listas" data-testid="cocina-listas" aria-label={K.listasTitle}>
      <header className="cocina-listas-head">
        <h2 className="cocina-listas-title">{K.listasTitle}</h2>
        <button type="button" className="cocina-listas-close" onClick={onClose}>
          {K.seePending}
        </button>
      </header>
      {rows.length === 0 ? (
        <p className="cocina-listas-empty" data-testid="cocina-listas-empty">
          {K.listasEmpty}
        </p>
      ) : (
        <ol className="cocina-listas-list">
          {rows.map((row) => {
            const title = kitchenTitle(row.order);
            const done = row.lines.filter((line) => line.done && !line.replaced && !line.voided);
            const apart = row.remake || done.length < 2 ? [] : done;
            return (
              <li
                key={row.key}
                className="cocina-listas-row"
                data-testid="cocina-listas-row"
                data-order={row.orderId}
              >
                <div className="cocina-listas-what">
                  <strong className="cocina-title">{title}</strong>
                  {row.replaced ? (
                    <span className="cocina-replaced" data-testid="cocina-listas-replaced">
                      {K.replacedTag}
                    </span>
                  ) : row.voided ? (
                    <span className="cocina-void" data-testid="cocina-listas-voided">
                      {K.voidedAgo}
                    </span>
                  ) : (
                    <span className="cocina-age">{K.readyAgo(minutesSince(row.readyAt, now))}</span>
                  )}
                  {row.remake && <span className="cocina-tag is-remake">{K.remakeTag}</span>}
                  <span className="cocina-listas-dishes">
                    {row.lines.map((line, i) => {
                      const dish = `${line.qty} ${line.name}`;
                      // #1712: with two or more dishes done, each goes back on its own.
                      if (apart.includes(line)) {
                        return (
                          <button
                            key={line.id}
                            type="button"
                            className="cocina-listas-dish"
                            data-testid="cocina-listas-dish"
                            aria-label={K.recallDishFor(dish, title, stationName)}
                            disabled={recalling.has(row.key)}
                            onClick={() => {
                              onRecallDish(row, line);
                            }}
                          >
                            <span>{dish}</span>
                            <span className="cocina-listas-dish-back">{K.dishBack}</span>
                          </button>
                        );
                      }
                      return (
                        <span key={line.id} data-replaced={line.replaced}>
                          {i > 0 && ' · '}
                          {line.replaced || line.voided ? <s>{dish}</s> : dish}
                        </span>
                      );
                    })}
                  </span>
                </div>
                {/* #1673: a replaced ticket has no "Listo" to take back: the REHACER is cooked. */}
                {/* TM-1960: nor has a ticket of voided dishes: it was never cooked. */}
                {!row.replaced && !row.voided && (
                  <button
                    type="button"
                    className="cocina-recall"
                    aria-label={K.recallFor(title, stationName)}
                    disabled={recalling.has(row.key)}
                    onClick={() => {
                      onRecall(row);
                    }}
                  >
                    {K.recall(stationName)}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
