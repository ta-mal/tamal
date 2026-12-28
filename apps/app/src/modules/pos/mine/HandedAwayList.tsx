import type { MyShift } from '../../../local/myShift';
import { S } from '../../../strings';
import { orderTitle } from '../orders';

const T = S.pos.mine;

/**
 * #1806 (proposed, recommended default "propina-quien-cobra", waiter loop r45): on Mi turno, the
 * tables she handed on today that someone else holds now, each with who collects its tips from
 * now on ("Mesa 2 · propina: Pepe"), under one line with the rule: what was paid before the
 * hand-over stays hers. Nothing when she handed nothing on.
 */
export function HandedAwayList({ rows }: { rows: MyShift['handedAway'] }) {
  if (rows.length === 0) return null;
  return (
    <div className="mine-open mine-handed-away" data-testid="mine-handed-away">
      <h3>{T.handedAwayTitle}</h3>
      <p className="mine-hint">{T.handedAwayExplain}</p>
      <ul className="mine-handed-list">
        {rows.map((row) => (
          <li key={row.orderId} className="mine-hint" data-testid="mine-handed-away-row">
            {T.handedAway(
              orderTitle({ channel: row.channel, table_label: row.tableLabel, name: row.name }),
              row.to,
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
