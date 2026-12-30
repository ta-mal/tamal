import type { Order } from '@tamal/api-client';
import { useRef, useState } from 'react';
import {
  answerAllowed,
  readAnswered,
  remakesToTell,
  saveAnswered,
} from '../../../local/remakeAfterVoid';
import { S } from '../../../strings';
import { usePosContext } from '../PosContext';
import './remakeVoided.css';

interface Props {
  order: Order;
  /** "Volver a pedir": the voided dish again as a new unsent line. Left out: "Entendido" only. */
  onOrderAgain?: ((lineId: string) => void) | undefined;
}

/**
 * TM-2195 (proposed, recommended default, waiter loop r140): on the table, a Rehacer this tablet
 * made that another tablet's void had already cancelled: "Tu Rehacer de Gringa no se hizo: lo
 * anularon." with "Volver a pedir" (1 tap: the dish is a new line, ready to send) and "Entendido".
 * Either answer is remembered on this tablet; nothing else changes the bill.
 */
export function RemakeVoidedNotice({ order, onOrderAgain }: Props) {
  const pos = usePosContext();
  const [answered, setAnswered] = useState<ReadonlySet<string>>(readAnswered);
  const lastAnswer = useRef<number | null>(null);
  const notices = remakesToTell(order, pos?.deviceId, answered);
  if (notices.length === 0) return null;
  /** False for the second tap of a double tap: the next notice has moved up under it. */
  const answer = (eventId: string): boolean => {
    const now = Date.now();
    if (!answerAllowed(lastAnswer.current, now)) return false;
    lastAnswer.current = now;
    setAnswered(saveAnswered(eventId));
    return true;
  };
  return (
    <>
      {notices.map(({ event, line }) => (
        <div key={event.id} className="pos-remake-voided" role="status" data-testid="remake-voided">
          <span className="pos-remake-voided-words">{S.pos.ticket.remakeVoided(line.name)}</span>
          {onOrderAgain !== undefined && (
            <button
              type="button"
              className="btn btn-primary"
              aria-label={S.pos.ticket.orderAgainSpoken(line.name)}
              onClick={() => {
                if (answer(event.id)) onOrderAgain(line.id);
              }}
            >
              {S.pos.ticket.orderAgain}
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              answer(event.id);
            }}
          >
            {S.pos.ticket.remakeVoidedOk}
          </button>
        </div>
      ))}
    </>
  );
}
