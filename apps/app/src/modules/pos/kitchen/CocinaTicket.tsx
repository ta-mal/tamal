import type { Station } from '@tamal/api-client';
import { useRef, useState } from 'react';
import {
  allVoided,
  type KitchenLineView,
  type KitchenTicketView,
} from '../../../local/kitchenDocs';
import { groupLines, isBigTicket, tapLines } from './cocinaGroups';
import { LineBody, SeatButtons } from './CocinaLine';
import { useTallTicket } from './cocinaTall';
import { firstNameOf } from '../order/senders';
import { K } from './kitchenStrings';

/** #1811: how long a press on a dish lasts before it opens "Pasar a…" in place of "hecho". */
export const LONG_PRESS_MS = 500;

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
  /** #1930: ids of the lines that are a dish the menu does not have ("Fuera de menú"). */
  offMenuLines?: ReadonlySet<string>;
  /** #1811: the other stations "Pasar a…" offers, in the bar's order. */
  others: readonly Pick<Station, 'id' | 'name'>[];
  /** #1811: the dish whose "Pasar a…" row is open on this ticket; null: none. */
  moving: string | null;
  /**
   * #1811: a long press (or a right click) on a dish: open its "Pasar a…", or say why not. On a
   * row of the same dish grouped (#1924) it is the row's first line: one plate moves at a time.
   */
  onMoveAsk: (line: KitchenLineView) => void;
  onMove: (line: KitchenLineView, to: Pick<Station, 'id' | 'name'>) => void;
  onMoveCancel: () => void;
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
  offMenuLines,
  others,
  moving,
  onMoveAsk,
  onMove,
  onMoveCancel,
  noteNew,
  onNoteSeen,
  onDish,
  onReady,
  onCheck,
  onVouch,
}: CocinaTicketProps) {
  // TM-2254: only a ticket taller than the screen's room gets a "Listo" stuck to its bottom.
  const cardRef = useRef<HTMLLIElement>(null);
  const tall = useTallTicket(cardRef);
  const press = useLongPress(onMoveAsk);
  // TM-1960: every dish voided: "Quitar" clears it, it was never made.
  const cancelled = allVoided(ticket.lines);
  const live = ticket.lines.filter(tappable);
  const anyDone = live.some(doneOf);
  // #1903: the sold-out dishes whose "Avisar al mesero" was tapped on this screen.
  const [told, setTold] = useState<ReadonlySet<string>>(() => new Set());
  const named = ticket.order.assigned_to === '' ? null : nameOf(ticket.order.assigned_to);
  // A person this tablet does not know reads as the tablets in general, never "Alguien".
  const waiter = named === K.someone ? null : named;
  // TM-2350: the header names the waiter by first name; nobody known (QR, app order): nothing.
  const waiterFirst = waiter === null ? '' : firstNameOf(waiter);
  const rest = live.filter((line) => !doneOf(line)).reduce((sum, line) => sum + line.plates, 0);
  // #1924: the same dish is one row with its count; a ticket of many rows takes two columns.
  // #2004: a row holds the dish across seats and done states, so it never splits while a plate
  // saves; each line keeps its own state, and the row stays busy while any of its plates saves.
  const rows = groupLines(ticket.lines, (line) => offMenuLines?.has(line.id) === true);
  return (
    <li
      ref={cardRef}
      className="cocina-ticket"
      data-testid="cocina-ticket"
      data-order={ticket.orderId}
      data-pace={pace}
      data-big={isBigTicket(rows.length)}
      data-tall={tall}
    >
      <header className="cocina-head">
        <strong className="cocina-title">{title}</strong>
        {waiterFirst !== '' && (
          <span className="cocina-waiter" data-testid="cocina-waiter">
            {`· ${waiterFirst}`}
          </span>
        )}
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
        ) : ticket.movedFrom !== null ? (
          <span className="cocina-tag is-moved" data-testid="cocina-moved-tag">
            {K.movedFrom(ticket.movedFrom)}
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
          // #1811 with #1924: "Pasar a…" moves the row's first line, so it names that plate only.
          // TODO: #2167 move a whole grouped row at once.
          const moved = `${line.qty} ${line.name}`;
          // #2004: what the row's tap writes (the plates left, or all of them to take back), and
          // the count it names: "Hecho: 2 Gringa" when 1 of 3 is already done.
          const tap = tapLines(row.lines, doneOf);
          const tapQty =
            tap.length === row.lines.length
              ? row.qty
              : String(tap.reduce((sum, l) => sum + Number(l.qty), 0));
          const dish = `${tapQty} ${line.name}`;
          const busy = row.lines.some(busyOf);
          // #2004: two seats or more show under the row, as buttons when the dish can be marked.
          const manySeats = row.seats.length > 1;
          // TM-2335: a visible "Pasar a…" on a dish that can still move, when there is a station
          // to pass it to; the long press stays as the shortcut.
          const passable = tappable(line) && line.movable && !done && others.length > 0;
          const body = (
            <LineBody
              line={line}
              qty={row.qty}
              done={done}
              offMenu={row.lines.some((l) => offMenuLines?.has(l.id) === true)}
              seats={manySeats && !tappable(line) ? row.seats : null}
              hideSeat={manySeats}
            />
          );
          return (
            <li
              key={line.id}
              className="cocina-line"
              data-passable={passable}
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
                  disabled={busy}
                  aria-busy={busy}
                  aria-label={done ? K.dishUndoFor(dish, title) : K.dishDoneFor(dish, title)}
                  {...press.handlers(line)}
                  onClick={() => {
                    if (press.consumed()) return;
                    onDish(tap);
                  }}
                >
                  {body}
                </button>
              ) : (
                body
              )}
              {passable && (
                <button
                  type="button"
                  className="cocina-pass"
                  data-testid="cocina-pass"
                  aria-label={K.moveOpenFor(moved)}
                  onClick={() => {
                    onMoveAsk(line);
                  }}
                >
                  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                    <path
                      d="M4 8h13m-4-4 4 4-4 4M20 16H7m4 4-4-4 4-4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}
              {tappable(line) && manySeats && (
                <SeatButtons
                  seats={row.seats}
                  name={line.name}
                  title={title}
                  doneOf={doneOf}
                  busy={busy}
                  onDish={onDish}
                />
              )}
              {moving === line.id && (
                <div
                  className="cocina-move"
                  role="group"
                  aria-label={K.moveAsk(moved)}
                  data-testid="cocina-move"
                >
                  <span className="cocina-move-title">{K.moveTitle}</span>
                  {others.map((station) => (
                    <button
                      key={station.id}
                      type="button"
                      className="cocina-move-to"
                      aria-label={K.moveFor(moved, station.name)}
                      onClick={() => {
                        onMove(line, station);
                      }}
                    >
                      {station.name}
                    </button>
                  ))}
                  <button type="button" className="cocina-move-cancel" onClick={onMoveCancel}>
                    {K.moveCancel}
                  </button>
                </div>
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

/**
 * #1811: a press held `LONG_PRESS_MS` on a dish (or a right click, a keyboard's context-menu key)
 * asks to move it; the tap that ends a long press is not also a "hecho".
 */
function useLongPress(onLong: (line: KitchenLineView) => void) {
  const timer = useRef<number | null>(null);
  const fired = useRef(false);
  const down = useRef(false);
  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    down.current = false;
  };
  return {
    handlers: (line: KitchenLineView) => ({
      onPointerDown: (event: { button: number }) => {
        stop();
        fired.current = false;
        // Only the main button (a finger, a left click) holds; a right click is the context menu.
        if (event.button !== 0) return;
        down.current = true;
        timer.current = window.setTimeout(() => {
          timer.current = null;
          fired.current = true;
          onLong(line);
        }, LONG_PRESS_MS);
      },
      onPointerUp: stop,
      onPointerLeave: stop,
      onPointerCancel: stop,
      onContextMenu: (event: { preventDefault: () => void }) => {
        event.preventDefault();
        // A finger held down (Android sends a context menu on a long press too): the click a
        // browser may send when it lifts is swallowed. A right click sends no click after it.
        fired.current = down.current;
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = null;
        onLong(line);
      },
    }),
    /** The click that ends a long press: swallowed once. */
    consumed: () => {
      const was = fired.current;
      fired.current = false;
      return was;
    },
  };
}
