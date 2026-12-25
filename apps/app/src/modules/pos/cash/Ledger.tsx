import type { CashMovement } from '@tamal/api-client';
import type { CashDesk } from '../../../local/shiftStore';
import { formatCentavos, S } from '../../../strings';

const T = S.pos.cash;

export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

const KIND_WORD: Record<CashMovement['kind'], string> = {
  cash_in: T.cashIn,
  cash_out: T.cashOut,
  withdrawal: T.withdrawal,
  correction: T.correction,
  write_off: T.writeOff,
};

/** The drawer's cash movements, oldest first, each with its "Corregir" where it has one. */
export function Ledger(props: {
  desk: Pick<CashDesk, 'movements' | 'receivedTwice' | 'refused'>;
  labelOf: (code: string) => string;
  onCorrect: (movement: CashMovement) => void;
}) {
  const { movements, receivedTwice, refused } = props.desk;
  return (
    <div className="cash-ledger">
      <h3>{T.inDrawer}</h3>
      {movements.length === 0 ? (
        <p className="cash-note">{T.noMovements}</p>
      ) : (
        <ul>
          {movements.map((m) => (
            <li key={m.id} className={`cash-row cash-${m.kind}`} data-testid="cash-row">
              <span className="cash-time">{time(m.created_at)}</span>
              <span className="cash-what">
                <b>{KIND_WORD[m.kind]}</b> {props.labelOf(m.reason_code)}
                {m.note != null && <i> {m.note}</i>}
                {receivedTwice.has(m.id) && (
                  // #1496: another drawer received the same cash of a closed corte
                  <span className="cash-twice" role="status" data-testid="cash-twice">
                    {T.receivedTwice}
                  </span>
                )}
                {refused.has(m.id) && (
                  // #1513: the server stored none of it: in no drawer, settling no hand-in
                  <span className="cash-refused" role="status" data-testid="cash-refused">
                    {T.movementRefused}
                  </span>
                )}
              </span>
              <span className="cash-amount">
                {m.kind === 'correction'
                  ? `${m.amount > 0 ? '+' : ''}${formatCentavos(m.amount)}`
                  : formatCentavos(m.amount)}
              </span>
              {/* #1502: a write-off is in no drawer, so it has no correction; nor has a
                  movement the server refused (#1513) */}
              {m.kind !== 'correction' && m.kind !== 'write_off' && !refused.has(m.id) ? (
                <button
                  type="button"
                  className="btn btn-outline cash-fix"
                  onClick={() => {
                    props.onCorrect(m);
                  }}
                >
                  {T.correct}
                </button>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
