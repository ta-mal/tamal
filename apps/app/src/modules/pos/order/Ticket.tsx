import type { Order, OrderLine } from '@tamal/api-client';
import { memo } from 'react';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { isSent } from '../orders';
import { pieces, type TicketRow, wholeQty } from './lines';

export interface TicketHandlers {
  onStep: (rowKey: string, by: 1 | -1) => void;
  onEdit: (rowKey: string) => void;
  onRemove: (rowKey: string) => void;
}

/** The quantity, the name and the price of a line, then what was chosen for it. */
function LineBody({ line }: { line: OrderLine }) {
  const modifiers = line.modifiers ?? [];
  const subs = modifiers.map((modifier) => {
    const delta = modifier.price_delta ?? 0;
    const times = modifier.qty ?? 1;
    const name = times > 1 ? `${times} × ${modifier.name}` : modifier.name;
    if (delta === 0) return name;
    const amount = formatCentavos(delta);
    return `${name} ${delta > 0 ? S.pos.item.extra(amount) : amount}`;
  });
  return (
    <span className="pos-tline-main">
      <span className="pos-tline-qty">
        {line.qty}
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
  const count = wholeQty(line.qty);
  return (
    <li className="pos-tline" data-line-key={key}>
      <LineBody line={line} />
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
          {count !== null && (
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
          )}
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
  /** Opens the payment sheet. */
  onPay?: () => void;
}

/**
 * The ticket: the lines of the order, the amount owed and what to do with each line not sent.
 * The amounts are the order's own (`order.totals`); nothing is added up here.
 */
export function Ticket({ order, rows, error, onDismissError, onPay, ...handlers }: TicketProps) {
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
                <LineBody line={row.line} />
              </li>
            ) : (
              <UnsentRow key={row.key} row={row} {...handlers} />
            ),
          )}
        </ul>
      )}

      <footer className="pos-ticket-foot">
        {/* TODO: #166 send to kitchen */}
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
        {onPay !== undefined && order !== null && order.totals.due > 0 && rows.length > 0 && (
          <button type="button" className="btn btn-primary btn-pos pos-pay-button" onClick={onPay}>
            <Icon name="cash" />
            {S.pos.pay.button}
            <span>{formatCentavos(order.totals.due)}</span>
          </button>
        )}
      </footer>
    </section>
  );
}
