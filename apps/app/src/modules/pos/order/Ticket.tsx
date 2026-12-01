import type { Order, OrderLine, PosSettings } from '@tamal/api-client';
import { memo, type ReactNode } from 'react';
import { es, formatCentavos } from '../../../strings';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { POS_CHOICES } from '../config';
import { type TicketRow, unsentByStation, wholeQty } from './lines';

/** The steps after this screen that are not built yet: each has its button and its sentence. */
export type LaterStep = keyof typeof es.pos.ticket.later;

/** What the ticket needs to know beyond the order: names for ids, and who is asking. */
export interface TicketContext {
  stations: readonly { id: string; name: string }[];
  settings: PosSettings | null;
  who: (staffId: string) => string | null;
  /** The person at the screen may take payments: "Cobrar" instead of "Pedir cuenta". */
  canPay: boolean;
}

export interface TicketHandlers {
  onStep: (rowKey: string, by: 1 | -1) => void;
  onEdit: (rowKey: string) => void;
  onRemove: (rowKey: string) => void;
  /** A line the kitchen has was tapped: its options. */
  onLine: (line: OrderLine) => void;
  onLater: (step: LaterStep) => void;
}

/** The quantity, the name and the price of a line, then what was chosen for it. */
function LineBody({ line, children }: { line: OrderLine; children?: ReactNode }) {
  const modifiers = line.modifiers ?? [];
  return (
    <span className="pos-line-main">
      <span className="pos-line-qty num">
        {line.qty}
        <span className="pos-line-times" aria-hidden="true">
          {' '}
          {es.pos.times}
        </span>
      </span>
      <span className="pos-line-name">{line.name}</span>
      {/* What was asked for, at the menu's price: discounts are said in the totals. */}
      <span className="pos-line-amount num">{formatCentavos(line.amounts.gross)}</span>
      {modifiers.length > 0 && (
        <span className="pos-line-sub">
          {es.pos.dots(
            modifiers.map((modifier) => {
              const delta = modifier.price_delta ?? 0;
              const times = modifier.qty ?? 1;
              const name =
                times > 1 ? es.pos.ticket.modifierTimes(times, modifier.name) : modifier.name;
              if (delta === 0) return name;
              const amount = formatCentavos(delta);
              return `${name} ${delta > 0 ? es.pos.item.extra(amount) : amount}`;
            }),
          )}
        </span>
      )}
      {line.note != null && (
        <span className="pos-line-sub is-note">{es.pos.quoted(line.note)}</span>
      )}
      {line.seat != null && <span className="pos-line-sub">{es.pos.ticket.seat(line.seat)}</span>}
      {children}
    </span>
  );
}

const stationName = (context: TicketContext, line: OrderLine) =>
  context.stations.find((station) => station.id === line.station_id)?.name ?? null;

/** A line a station received: tappable for its options, or struck through once cancelled. */
const SentLine = memo(function SentLine({
  line,
  context,
  onLine,
}: {
  line: OrderLine;
  context: TicketContext;
  onLine: (line: OrderLine) => void;
}) {
  const voided = line.void;
  if (voided != null) {
    const reason =
      context.settings?.void_reasons.find((each) => each.code === voided.reason_code)?.label_es ??
      null;
    const authorizer = voided.authorized_by == null ? null : context.who(voided.authorized_by);
    const facts = [
      reason,
      authorizer === null ? context.who(voided.by) : es.pos.ticket.authorizedBy(authorizer),
      voided.was_prepared ? es.pos.ticket.wasPrepared : null,
    ].filter((fact): fact is string => fact !== null);
    return (
      <li className="pos-line is-void">
        <LineBody line={line}>
          <span className="pos-line-sub is-tags">
            <span className="pill pill-danger">
              {es.pos.ticket.cancelled(es.pos.clock(voided.at))}
            </span>
            {facts.length > 0 && <span>{es.pos.dots(facts)}</span>}
          </span>
        </LineBody>
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        className="pos-line is-sent"
        onClick={() => {
          onLine(line);
        }}
      >
        <LineBody line={line}>
          <span className="pos-line-sub is-tags">
            {line.sent_at != null && (
              <span className="pill pill-ok">
                <Icon name="check" />
                {es.pos.ticket.sentTo(stationName(context, line), es.pos.clock(line.sent_at))}
              </span>
            )}
            {line.discount != null && (
              <span className="pill pill-ok">{es.pos.ticket.discount}</span>
            )}
          </span>
        </LineBody>
      </button>
    </li>
  );
});

/** A line not sent yet: how many, with one more and one less, edit, and take off. */
const UnsentLine = memo(function UnsentLine({
  row,
  onStep,
  onEdit,
  onRemove,
}: { row: TicketRow } & Pick<TicketHandlers, 'onStep' | 'onEdit' | 'onRemove'>) {
  const { key, line } = row;
  const count = wholeQty(line.qty);
  return (
    <li className="pos-line is-unsent">
      <LineBody line={line} />
      <div className="pos-line-controls">
        {count !== null && (
          <span className="pos-stepper" role="group" aria-label={es.pos.ticket.quantity}>
            <button
              type="button"
              className="pos-step"
              aria-label={es.pos.ticket.oneLess(line.name)}
              disabled={count <= 1}
              onClick={() => {
                onStep(key, -1);
              }}
            >
              <Icon name="minus" />
            </button>
            <span className="pos-stepper-value num" aria-hidden="true">
              {count}
            </span>
            <button
              type="button"
              className="pos-step"
              aria-label={es.pos.ticket.oneMore(line.name)}
              onClick={() => {
                onStep(key, 1);
              }}
            >
              <Icon name="plus" />
            </button>
          </span>
        )}
        <span className="pos-line-edit">
          <button
            type="button"
            className="btn pos-edit"
            aria-label={es.pos.ticket.editSpoken(line.name)}
            onClick={() => {
              onEdit(key);
            }}
          >
            <Icon name="edit" />
            {es.pos.ticket.edit}
          </button>
          <button
            type="button"
            className="pos-step"
            aria-label={es.pos.ticket.remove(line.name)}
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

interface TicketLinesProps {
  sent: readonly OrderLine[];
  rows: readonly TicketRow[];
  context: TicketContext;
  handlers: TicketHandlers;
}

/** The lines of the ticket: what the kitchen has, then what waits to be sent. */
export function TicketLines({ sent, rows, context, handlers }: TicketLinesProps) {
  if (sent.length === 0 && rows.length === 0) {
    return (
      <div className="pos-empty">
        <b>{es.pos.ticket.emptyTitle}</b>
        <span>{es.pos.ticket.emptyBody}</span>
      </div>
    );
  }
  const waiting = unsentByStation(rows, context.stations).map(({ name, count }) =>
    es.pos.ticket.forStation(count, name),
  );
  return (
    <>
      {sent.length > 0 && (
        <>
          <h3 className="pos-ticket-group">{es.pos.ticket.sent}</h3>
          <ul className="pos-lines">
            {sent.map((line) => (
              <SentLine key={line.id} line={line} context={context} onLine={handlers.onLine} />
            ))}
          </ul>
        </>
      )}
      {rows.length > 0 && (
        <>
          <h3 className="pos-ticket-group is-pending">
            {es.pos.dots([es.pos.ticket.toSend, ...waiting])}
          </h3>
          <ul className="pos-lines">
            {rows.map((row) => (
              <UnsentLine
                key={row.key}
                row={row}
                onStep={handlers.onStep}
                onEdit={handlers.onEdit}
                onRemove={handlers.onRemove}
              />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

interface TicketFootProps {
  order: Order;
  unsent: number;
  canPay: boolean;
  onLater: (step: LaterStep) => void;
}

/** The totals, straight from the document, and the two next steps. */
export function TicketFoot({ order, unsent, canPay, onLater }: TicketFootProps) {
  const { totals } = order;
  return (
    <div className="pos-ticket-foot">
      {totals.paid > 0 && (
        <p className="note pos-note-warn">
          <Icon name="info" />
          <span>{es.pos.ticket.locked}</span>
        </p>
      )}
      <dl className="pos-totals">
        {totals.discount > 0 && (
          <div className="is-discount">
            <dt>{es.pos.ticket.discount}</dt>
            <dd className="num">{es.pos.minus(formatCentavos(totals.discount))}</dd>
          </div>
        )}
        <div className="is-total">
          <dt>{es.pos.ticket.total}</dt>
          <dd className="num">{formatCentavos(totals.total)}</dd>
        </div>
        <div>
          <dt>{es.pos.ticket.tax}</dt>
          <dd className="num">{formatCentavos(totals.tax)}</dd>
        </div>
        {totals.paid > 0 && (
          <>
            <div>
              <dt>{es.pos.ticket.paid}</dt>
              <dd className="num">{formatCentavos(totals.paid)}</dd>
            </div>
            <div className="is-due">
              <dt>{es.pos.ticket.due}</dt>
              <dd className="num">{formatCentavos(totals.due)}</dd>
            </div>
          </>
        )}
      </dl>
      {POS_CHOICES.laterSteps === 'announced' && (
        <div className="pos-ticket-actions">
          <Button
            size="lg"
            variant={unsent > 0 ? 'secondary' : 'primary'}
            icon={canPay ? 'cash' : 'receipt'}
            onClick={() => {
              onLater(canPay ? 'pay' : 'bill');
            }}
          >
            {canPay ? es.pos.ticket.pay : es.pos.ticket.askBill}
          </Button>
          <Button
            size="lg"
            variant={unsent > 0 ? 'primary' : 'secondary'}
            icon="send"
            onClick={() => {
              onLater('send');
            }}
          >
            {unsent > 0 ? es.pos.ticket.sendCount(unsent) : es.pos.ticket.send}
          </Button>
        </div>
      )}
    </div>
  );
}
