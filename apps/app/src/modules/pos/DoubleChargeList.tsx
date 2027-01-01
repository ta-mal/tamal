import { S } from '../../strings';
import { usePosContext } from './PosContext';
import { alertOf, corteLines } from './doubleChargeView';
import { useDoubleCharges } from './useDoubleCharges';
import './doubleCharge.css';

const T = S.pos.pay.double;

function AlertRows() {
  const { rows, names } = useDoubleCharges();
  if (rows.length === 0) return null;
  return (
    <section className="double-list" aria-label={T.alertsTitle} data-testid="double-alerts">
      <h2>{T.alertsTitle}</h2>
      <ul>
        {rows.map((row) => {
          const { line, who } = alertOf(row, names);
          return (
            <li key={row.charge.payment.id}>
              <b>{line}</b>
              <small>{who}</small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * TM-2151 (proposed, recommended default (waiter loop r130)): Alertas lists every check charged
 * twice in the last 12 hours, "Mesa 4 cobrada dos veces · $130.00 de más", until the extra payment
 * is taken back. Information, like "Agotados ahora": nothing to mark as seen. Only on a paired
 * tablet, which holds the bills; the back office's browser shows none.
 */
export function DoubleChargeAlerts() {
  return usePosContext() === null ? null : <AlertRows />;
}

/**
 * TM-2151: the corte of this drawer names, by the person who took each, the extra payments taken
 * into it, until each is taken back: the cash in the count may be off by that much.
 */
// TODO: #2161 list double charges in the server's ShiftReport and the back office's corte too.
export function DoubleChargeCorte({ shiftId }: { shiftId: string }) {
  const { rows, names } = useDoubleCharges();
  const lines = corteLines(
    rows.map((row) => row.order).filter((order, n, all) => all.indexOf(order) === n),
    shiftId,
    names,
  );
  if (lines.length === 0) return null;
  return (
    <section className="double-list" aria-label={T.corteTitle} data-testid="double-corte">
      <h3>{T.corteTitle}</h3>
      <ul>
        {lines.map((one) => (
          <li key={one.key}>{one.text}</li>
        ))}
      </ul>
    </section>
  );
}
