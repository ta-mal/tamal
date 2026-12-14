import type { Order, OrderLine } from '@tamal/api-client';
import { memo } from 'react';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { isSent } from '../orders';
import {
  isWeightLine,
  kilosText,
  pieces,
  steppable,
  type TicketRow,
  unsentRows,
  wholeQty,
} from './lines';

/** The hour and minute a line was sent, on the tablet's clock. */
function clockOf(instant: string | null | undefined): string {
  if (instant == null) return '';
  return new Intl.DateTimeFormat('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(instant));
}

export interface TicketHandlers {
  onStep: (rowKey: string, by: 1 | -1) => void;
  onEdit: (rowKey: string) => void;
  onRemove: (rowKey: string) => void;
}

/** The quantity, the name and the price of a line, then what was chosen for it. */
function LineBody({ line, weight }: { line: OrderLine; weight: boolean }) {
  const modifiers = line.modifiers ?? [];
  const subs = modifiers.map((modifier) => {
    const delta = modifier.price_delta ?? 0;
    const times = modifier.qty ?? 1;
    const name = times > 1 ? `${times} × ${modifier.name}` : modifier.name;
    if (delta === 0) return name;
    const amount = formatCentavos(delta);
    return `${name} ${delta > 0 ? S.pos.item.extra(amount) : amount}`;
  });
  if (line.seat != null) subs.push(S.pos.item.seatN(line.seat));
  const byWeight = weight;
  return (
    <span className="pos-tline-main">
      <span className="pos-tline-qty">
        {byWeight ? kilosText(line.qty) : line.qty}
        <span aria-hidden="true"> {S.pos.ticket.times}</span>
      </span>
      <span className="pos-tline-name">{line.name}</span>
      {/* What was asked for, at the menu's price (with IVA); discounts are said in the total. */}
      <span className="pos-tline-amount">{formatCentavos(line.amounts.gross)}</span>
      {subs.length > 0 && <span className="pos-tline-sub">{subs.join(', ')}</span>}
      {line.note != null && line.note !== '' && (
        <span className="pos-tline-sub is-note">“{line.note}”</span>
      )}
    </span>
  );
}

type RowProps = { row: TicketRow } & TicketHandlers;

/** A line not sent yet: how many, with one more and one less, change, and take off. */
const UnsentRow = memo(function UnsentRow({ row, onStep, onEdit, onRemove }: RowProps) {
  const { key, line } = row;
  const count = steppable(row) ? wholeQty(line.qty) : null;
  return (
    <li className="pos-tline" data-line-key={key}>
      <LineBody line={line} weight={row.weight} />
      <div className="pos-tline-controls">
        {count !== null && (
          <span className="pos-stepper" role="group" aria-label={line.name}>
            <button
              type="button"
              className="pos-step"
              aria-label={S.pos.ticket.oneLess(line.name)}
              disabled={count <= 1}
              onClick={() => {
                onStep(key, -1);
              }}
            >
              <Icon name="minus" />
            </button>
            <span className="pos-stepper-value" aria-hidden="true">
              {count}
            </span>
            <button
              type="button"
              className="pos-step"
              aria-label={S.pos.ticket.oneMore(line.name)}
              onClick={() => {
                onStep(key, 1);
              }}
            >
              <Icon name="plus" />
            </button>
          </span>
        )}
        <span className="pos-tline-actions">
          <button
            type="button"
            className="pos-edit"
            aria-label={S.pos.ticket.editSpoken(line.name)}
            onClick={() => {
              onEdit(key);
            }}
          >
            <Icon name="edit" />
            {S.pos.ticket.edit}
          </button>
          <button
            type="button"
            className="pos-step"
            aria-label={S.pos.ticket.remove(line.name)}
            onClick={() => {
              onRemove(key);
            }}
          >
            <Icon name="trash" />
          </button>
        </span>
      </div>
    </li>
  );
});

interface TicketProps extends TicketHandlers {
  /** Null until the first dish opens it. */
  order: Order | null;
  rows: readonly TicketRow[];
  /** The last refusal, in words. */
  error: string | null;
  onDismissError: () => void;
  /** Opens the payment sheet; left out for a person without `pos.pay`, so there is no button. */
  onPay?: (() => void) | undefined;
  sending: boolean;
  /** What the last "enviar" did: where it went, or which printer did not answer. */
  sendNote: { tone: 'ok' | 'bad'; text: string } | null;
  onSend: () => void;
  /** #174: prints the bill before payment. */
  onBill?: () => void;
  /** A line the kitchen has, to void (#168). */
  onVoid: (line: OrderLine) => void;
  /** Lines voided after they were sent: shown crossed out, with who, why and when. */
  voided: readonly OrderLine[];
  /** The ids of the dishes sold by weight: a voided "2" of one of them is 2 kg. */
  weightItems?: ReadonlySet<string> | undefined;
  names: Readonly<Record<string, string>>;
  reasons: Readonly<Record<string, string>>;
}

/**
 * The ticket: the lines of the order, the amount owed and what to do with each line not sent.
 * The amounts are the order's own (`order.totals`); nothing is added up here.
 */
export function Ticket({
  order,
  rows,
  error,
  onDismissError,
  onPay,
  sending,
  sendNote,
  onSend,
  onBill,
  onVoid,
  voided,
  weightItems,
  names,
  reasons,
  ...handlers
}: TicketProps) {
  const unsent = pieces(unsentRows(rows));
  return (
    <section className="pos-ticket" aria-label={S.pos.ticket.label}>
      <header className="pos-ticket-head">
        <h2>{S.pos.ticket.label}</h2>
        {rows.length > 0 && <span>{S.pos.ticket.pieces(pieces(rows))}</span>}
      </header>

      {error !== null && (
        <p className="pos-ticket-error" role="alert">
          <span>{error}</span>
          <button type="button" className="pos-sheet-close" onClick={onDismissError}>
            <Icon name="close" />
            <span className="pos-sr">{S.pos.floor.close}</span>
          </button>
        </p>
      )}

      {rows.length === 0 ? (
        <div className="pos-empty">
          <b>{S.pos.ticket.emptyTitle}</b>
          <span>{S.pos.ticket.emptyBody}</span>
        </div>
      ) : (
        <ul className="pos-tlines">
          {rows.map((row) =>
            isSent(row.line) ? (
              <li key={row.key} className="pos-tline is-sent" data-line-key={row.key}>
                <LineBody line={row.line} weight={row.weight} />
                <span className="pos-sent-mark">
                  <Icon name="check" />
                  {S.pos.ticket.sentAt(clockOf(row.line.sent_at))}
                </span>
                <button
                  type="button"
                  className="pos-void-btn"
                  aria-label={S.pos.ticket.void(row.line.name)}
                  onClick={() => {
                    onVoid(row.line);
                  }}
                >
                  {S.pos.ticket.voidButton}
                </button>
              </li>
            ) : (
              <UnsentRow key={row.key} row={row} {...handlers} />
            ),
          )}
        </ul>
      )}

      {voided.length > 0 && (
        <>
          <h3 className="pos-voided-title">{S.pos.ticket.voided}</h3>
          <ul className="pos-tlines" aria-label={S.pos.ticket.voided}>
            {voided.map((line) => (
              <li key={line.id} className="pos-tline is-voided" data-void-line={line.id}>
                <LineBody line={line} weight={isWeightLine(line, weightItems)} />
                <span className="pos-sent-mark">{S.pos.ticket.voidedMark}</span>
                <small className="pos-void-trail">
                  {S.pos.ticket.voidedBy(
                    names[line.void?.by ?? ''] ?? '',
                    names[line.void?.authorized_by ?? ''] ?? '',
                    clockOf(line.void?.at),
                  )}
                </small>
                <small className="pos-void-trail">
                  {S.pos.ticket.voidedWhy(
                    reasons[line.void?.reason_code ?? ''] ?? line.void?.reason_code ?? '',
                    line.void?.was_prepared === true,
                  )}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}

      <footer className="pos-ticket-foot">
        {sendNote !== null && (
          <p
            className={`pos-send-note is-${sendNote.tone}`}
            role={sendNote.tone === 'bad' ? 'alert' : 'status'}
          >
            {sendNote.text}
          </p>
        )}
        {rows.length > 0 &&
          (unsent > 0 ? (
            <button
              type="button"
              className="btn btn-primary btn-pos btn-block pos-send"
              disabled={sending}
              onClick={onSend}
            >
              <Icon name="send" />
              {sending ? S.pos.ticket.sending : S.pos.ticket.send(unsent)}
            </button>
          ) : (
            <p className="pos-all-sent">
              <Icon name="check" />
              {S.pos.ticket.allSent}
            </p>
          ))}
        <p className="pos-ticket-total">
          <span>{S.pos.order.total}</span>
          <b data-testid="order-total">{formatCentavos(order?.totals.total ?? 0)}</b>
        </p>
        <small>{S.pos.ticket.taxIncluded}</small>
        {order !== null && order.totals.paid > 0 && (
          <dl className="pos-paid-lines">
            <div>
              <dt>{S.pos.pay.paid}</dt>
              <dd data-testid="order-paid">{formatCentavos(order.totals.paid)}</dd>
            </div>
            {order.totals.tip > 0 && (
              <div>
                <dt>{S.pos.pay.tipLabel}</dt>
                <dd data-testid="order-tip">{formatCentavos(order.totals.tip)}</dd>
              </div>
            )}
            <div>
              <dt>{S.pos.pay.dueLabel}</dt>
              <dd data-testid="order-due">{formatCentavos(order.totals.due)}</dd>
            </div>
          </dl>
        )}
        {onBill !== undefined && order !== null && order.totals.due > 0 && rows.length > 0 && (
          <button
            type="button"
            className="btn btn-outline btn-pos btn-block pos-bill-button"
            disabled={sending}
            onClick={onBill}
          >
            <Icon name="receipt" />
            {S.pos.ticket.bill}
          </button>
        )}
        {onPay !== undefined && order !== null && order.totals.due > 0 && rows.length > 0 && (
          <button
            type="button"
            // Sending is the next step while dishes wait; paying is, once all went.
            className={`btn ${unsent > 0 ? 'btn-outline' : 'btn-primary'} btn-pos pos-pay-button`}
            onClick={onPay}
          >
            <Icon name="cash" />
            {S.pos.pay.button}
            <span>{formatCentavos(order.totals.due)}</span>
          </button>
        )}
      </footer>
    </section>
  );
}
