import { useState } from 'react';
import {
  allVoided,
  type KitchenLineView,
  type KitchenTicketView,
} from '../../../local/kitchenDocs';
import { groupLines, isBigTicket } from './cocinaGroups';
import { K } from './kitchenStrings';

/**
 * #1903 (proposed, recommended default "avisar-meseros"): what "Avisar al mesero" says: whose
 * table it is, and that the waiter's tablet already shows the mark (it is derived there from the
 * same sold-out mark; nothing is sent). No waiter known (a counter order): the tablets show it.
 */
export function toldText(waiter: string | null, title: string, dish: string): string {
  return K.told(waiter, title, dish);
}

/** #1580: the doubtful kitchen event a manager is asked to confirm. */
export interface VouchAsk {
  eventId: string;
  what: string;
  who: string;
}

interface CocinaTicketProps {
  ticket: KitchenTicketView;
  title: string;
  minutes: number;
  /** #1649: "Para las 2:30 p. m." of a take-out for later, in place of the age; else null. */
  pickup: string | null;
  pace: 'ok' | 'slow' | 'late';
  /** #1712: each dish as it shows now: done, with this screen's taps still saving counted. */
  doneOf: (line: KitchenLineView) => boolean;
  /** #1712: a dish whose last tap the tablet has not read yet: no second tap until it has. */
  busyOf: (line: KitchenLineView) => boolean;
  /** #1580: names of the staff, for "Listo de Chuy sin comprobar". */
  nameOf: (staffId: string) => string;
  /** #1580: a manager can confirm here (a PIN pad is reachable). */
  canVouch: boolean;
  checking: boolean;
  /** #1924: the lines of the row tapped (more than one when the same dish is grouped). */
  onDish: (lines: KitchenLineView[]) => void;
  /** TM-2156: the table's note changed after this ticket was sent and the cook has not seen it. */
  noteNew: boolean;
  /** TM-2156: the cook tapped the new note: it reads as seen on this screen. */
  onNoteSeen: () => void;
  onReady: () => void;
  onCheck: () => void;
  onVouch: (ask: VouchAsk) => void;
}

/** #1712: a dish the cook can tap done or back: not cancelled, not replaced by a REHACER. */
export function tappable(line: KitchenLineView): boolean {
  return !line.voided && !line.replaced;
}

/**
 * One Cocina ticket (TM-1407): the table or order, how long ago it was sent, its dishes and a big
 * "Listo". #1712 (proposed, recommended default "listo-por-platillo"): each dish is a button;
 * one tap marks it done (check, struck, grey, "Deshacer" on it) and one more takes it back. Once
 * some are done the big button reads "Listo lo que falta (1)".
 */
export function CocinaTicket({
  ticket,
  title,
  minutes,
  pickup,
  pace,
  doneOf,
  busyOf,
  nameOf,
  canVouch,
  checking,
  noteNew,
  onNoteSeen,
  onDish,
  onReady,
  onCheck,
  onVouch,
}: CocinaTicketProps) {
  // TM-1960: every dish voided: "Quitar" clears it, it was never made.
  const cancelled = allVoided(ticket.lines);
  const live = ticket.lines.filter(tappable);
  const anyDone = live.some(doneOf);
  // #1903: the sold-out dishes whose "Avisar al mesero" was tapped on this screen.
  const [told, setTold] = useState<ReadonlySet<string>>(() => new Set());
  const named = ticket.order.assigned_to === '' ? null : nameOf(ticket.order.assigned_to);
  // A person this tablet does not know reads as the tablets in general, never "Alguien".
  const waiter = named === K.someone ? null : named;
  const rest = live.filter((line) => !doneOf(line)).reduce((sum, line) => sum + line.plates, 0);
  // #1924: the same dish is one row with its count; a ticket of many rows takes two columns.
  // The rows follow what the list says (`line.done`), not this screen's taps still saving: a row
  // keeps together, and busy, until its last plate is saved.
  const rows = groupLines(ticket.lines, (line) => tappable(line) && line.done);
  return (
    <li
      className="cocina-ticket"
      data-testid="cocina-ticket"
      data-order={ticket.orderId}
      data-pace={pace}
      data-big={isBigTicket(rows.length)}
    >
      <header className="cocina-head">
        <strong className="cocina-title">{title}</strong>
        {pickup === null ? (
          <span className="cocina-age">{K.ago(minutes)}</span>
        ) : (
          <span className="cocina-age cocina-pickup" data-testid="cocina-pickup">
            {pickup}
          </span>
        )}
        {ticket.remake !== null ? (
          <span className="cocina-tag is-remake" data-testid="cocina-remake-tag">
            {K.remakeTag}
          </span>
        ) : (
          ticket.addition && <span className="cocina-tag">{K.addition}</span>
        )}
        {ticket.allergyLineIds.length > 0 && (
          <span className="cocina-tag is-allergy" data-testid="cocina-allergy-tag">
            {K.allergyTag}
          </span>
        )}
      </header>
      {(ticket.order.note?.trim() ?? '') !== '' &&
        (noteNew ? (
          // TM-2156: a note saved after Enviar: tagged "Nota nueva" until the cook taps it.
          <button
            type="button"
            className="cocina-table-note is-new"
            data-testid="cocina-table-note"
            aria-label={K.noteNewFor(title, ticket.order.note?.trim() ?? '')}
            onClick={onNoteSeen}
          >
            <span className="cocina-tag is-new-note" data-testid="cocina-note-new">
              {K.noteNew}
            </span>
            {K.tableNote(ticket.order.note?.trim() ?? '')}
          </button>
        ) : (
          // #1883 "Nota de mesa": the table's note above the dishes, read before them.
          <p className="cocina-table-note" data-testid="cocina-table-note">
            {K.tableNote(ticket.order.note?.trim() ?? '')}
          </p>
        ))}
      {ticket.remake?.replaces === true && (
        <p className="cocina-remake-replaces" data-testid="cocina-remake-replaces">
          {K.remakeReplaces}
        </p>
      )}
      <ul className="cocina-lines">
        {rows.map((row) => {
          const { line } = row;
          const done = tappable(line) && row.lines.every(doneOf);
          const dish = `${row.qty} ${line.name}`;
          const body = <LineBody line={line} qty={row.qty} done={done} />;
          return (
            <li
              key={line.id}
              className="cocina-line"
              data-voided={line.voided}
              data-replaced={line.replaced}
              data-done={done}
              data-testid="cocina-line"
            >
              {tappable(line) ? (
                <button
                  type="button"
                  className="cocina-line-tap"
                  aria-pressed={done}
                  disabled={row.lines.some(busyOf)}
                  aria-busy={row.lines.some(busyOf)}
                  aria-label={done ? K.dishUndoFor(dish, title) : K.dishDoneFor(dish, title)}
                  onClick={() => {
                    onDish(row.lines);
                  }}
                >
                  {body}
                </button>
              ) : (
                body
              )}
              {/* TODO: #1913 "Solo salen 3": the cook says how many of the line can still come. */}
              {line.soldOut &&
                !done &&
                (told.has(line.id) ? (
                  <p className="cocina-told" role="status" data-testid="cocina-told">
                    {toldText(waiter, title, line.name)}
                  </p>
                ) : (
                  <button
                    type="button"
                    className="cocina-tell"
                    data-testid="cocina-tell"
                    aria-label={K.tellFor(dish, title)}
                    onClick={() => {
                      setTold((before) => new Set([...before, line.id]));
                    }}
                  >
                    {K.tell}
                  </button>
                ))}
            </li>
          );
        })}
      </ul>
      {ticket.remake?.change != null && (
        <p className="cocina-remake-line" data-testid="cocina-remake-change">
          {K.remakeChange(ticket.remake.change)}
        </p>
      )}
      {ticket.remake?.reason != null && (
        <p className="cocina-remake-reason" data-testid="cocina-remake-reason">
          {K.remakeReason(ticket.remake.reason)}
        </p>
      )}
      {ticket.doubtful.map((doubt) => {
        const what = doubt.kind === 'kitchen_ready' ? K.ready : K.check;
        const who = nameOf(doubt.by);
        return (
          <p key={doubt.eventId} className="cocina-doubt" data-testid="cocina-doubt">
            <span>{K.doubt(what, who)}</span>
            {canVouch && (
              <button
                type="button"
                className="cocina-doubt-button"
                aria-label={K.vouchFor(what, who)}
                onClick={() => {
                  onVouch({ eventId: doubt.eventId, what, who });
                }}
              >
                {K.vouch}
              </button>
            )}
          </p>
        );
      })}
      {ticket.allergyLineIds.length > 0 &&
        (ticket.allergyChecked || checking ? (
          <p className="cocina-checked" role="status" data-testid="cocina-checked">
            {K.checked}
          </p>
        ) : (
          <button
            type="button"
            className="cocina-check"
            aria-label={K.checkFor(title)}
            onClick={onCheck}
          >
            {K.check}
          </button>
        ))}
      <button
        type="button"
        className="cocina-ready"
        aria-label={cancelled ? K.dismissFor(title) : K.readyFor(title)}
        onClick={onReady}
      >
        {cancelled ? K.dismiss : anyDone && rest > 0 ? K.readyRest(rest) : K.ready}
      </button>
    </li>
  );
}

/** What a dish line says: quantity, name, its marks, options, allergy, note and seat. */
function LineBody({ line, qty, done }: { line: KitchenLineView; qty: string; done: boolean }) {
  return (
    <>
      <span className="cocina-dish">
        {done && (
          <span className="cocina-check-mark" aria-hidden="true">
            ✓
          </span>
        )}
        <b>{qty}</b> {line.voided || line.replaced || done ? <s>{line.name}</s> : line.name}
        {done && <span className="cocina-dish-undo">{K.undo}</span>}
      </span>
      {line.voided && <span className="cocina-void">{K.doNotMake}</span>}
      {line.replaced && !line.voided && (
        <span className="cocina-replaced" data-testid="cocina-replaced">
          {K.replacedTag}
        </span>
      )}
      {line.soldOut && !done && (
        <span className="cocina-void" data-testid="cocina-sold-out">
          {K.soldOut}
        </span>
      )}
      {line.modifiers.map((modifier) => (
        <span key={modifier} className="cocina-mod">
          + {modifier}
        </span>
      ))}
      {line.allergy !== null && !line.voided && (
        <span className="cocina-allergy" data-testid="cocina-allergy">
          {K.allergy(line.allergy)}
        </span>
      )}
      {line.note !== null && <span className="cocina-note">{line.note}</span>}
      {line.seat !== null && <span className="cocina-seat">{K.seat(line.seat)}</span>}
    </>
  );
}
