import { hasPermission, type Order } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import { type MouseEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef } from 'react';
import type { FloorTable } from '../../../local/queries';
import { SHEET, useBackAnswer } from '../../../shell/backGesture';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { counts } from '../order/lines';
import { payTarget } from '../order/payTarget';
import { usePosContext } from '../PosContext';
import { amountLeft, minutesOpen, orderTitle, stageOf } from '../orders';
import type { OrderTarget } from '../useOrderActions';
import { OrderCard } from './OrderCard';
import { OrderFacts, STAGE_PILL } from './TableTile';

interface SheetProps {
  title: string;
  /** Under the title, smaller: what the sheet is about. */
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  /** Pinned under the scrolling body: the button that finishes what the sheet asks for. */
  footer?: ReactNode;
  /** #1954: one button beside the title (it takes no room from the body). */
  action?: ReactNode;
}

/**
 * A modal over the floor: the browser's own `<dialog>`, so the floor behind cannot be reached
 * while it is open, focus goes in and comes back on close, and Escape closes it. It is only
 * mounted while something is shown.
 */
export function Sheet({ title, subtitle, onClose, children, footer, action }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // TM-2140: the system Back closes the sheet before it leaves the screen under it.
  useBackAnswer(onClose, SHEET);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
    };
  }, []);
  const closeIfOutside = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget) onClose();
  };
  return (
    <dialog
      ref={ref}
      className="pos-sheet"
      aria-labelledby={titleId}
      onClick={closeIfOutside}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="pos-sheet-box">
        <header className="pos-sheet-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle !== undefined && <p className="pos-sheet-sub">{subtitle}</p>}
          </div>
          {action}
          <button type="button" className="pos-sheet-close" onClick={onClose}>
            <Icon name="close" />
            <span className="pos-sr">{S.pos.floor.close}</span>
          </button>
        </header>
        <div className="pos-sheet-body">{children}</div>
        {footer !== undefined && <footer className="pos-sheet-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}

interface OrderDetailProps {
  order: Order;
  now: number;
  who: (staffId: string) => string | null;
  weightItems?: ReadonlySet<string> | undefined;
}

/** An order as the card of its table: who, how long, what was asked for and what is owed. */
function OrderDetail({ order, now, who, weightItems }: OrderDetailProps) {
  const stage = stageOf(order, now);
  // A dish changed before it was sent is one line on the card: the one that replaced the other.
  const lines = (order.lines ?? []).filter(counts);
  const person = who(order.assigned_to);
  return (
    <article className="pos-detail" data-order-id={order.id}>
      <p className="pos-detail-facts">
        <span className={STAGE_PILL[stage]}>{S.pos.stage[stage]}</span>
        <small className="pos-folio">{order.folio}</small>
      </p>
      <p className="pos-detail-who">
        {person !== null && <span>{S.pos.order.by(person)}</span>}
        <small>
          <OrderFacts order={order} who={null} minutes={minutesOpen(order, now)} />
        </small>
      </p>
      <h3 className="pos-detail-title">{S.pos.order.lines}</h3>
      {lines.length === 0 ? (
        <p className="pos-detail-empty">{S.pos.order.noLines}</p>
      ) : (
        <ul className="pos-lines">
          {lines.map((line) => (
            <li key={line.id}>
              <span className="pos-line-qty">{formatLineQty(line, weightItems)}</span>
              <span className="pos-line-name">
                {line.name}
                {line.note != null && line.note !== '' && <small>{line.note}</small>}
              </span>
              <span className="pos-line-amount">{formatCentavos(line.amounts.net)}</span>
            </li>
          ))}
        </ul>
      )}
      <dl className="pos-sums">
        <div>
          <dt>{S.pos.order.total}</dt>
          <dd>{formatCentavos(order.totals.total)}</dd>
        </div>
        {order.totals.paid > 0 && (
          <div>
            <dt>{S.pos.order.paid}</dt>
            <dd>{formatCentavos(order.totals.paid)}</dd>
          </div>
        )}
        <div className="is-due">
          <dt>{S.pos.order.due}</dt>
          <dd>{formatCentavos(amountLeft(order) ?? order.totals.due)}</dd>
        </div>
      </dl>
    </article>
  );
}

export type Picked = { kind: 'table'; tableId: string } | { kind: 'order'; orderId: string };

interface FloorSheetProps {
  picked: Picked | null;
  floorTables: readonly FloorTable[];
  elsewhere: readonly Order[];
  now: number;
  who: (staffId: string) => string | null;
  /** The dishes sold by weight, so a line of "2" reads "2 kg" (#749). */
  weightItems?: ReadonlySet<string> | undefined;
  onClose: () => void;
  /** "Seguir pedido" on an order, or a pick among a table's orders: go to the order screen. */
  onOrder: (target: OrderTarget) => void;
  /**
   * #1693: "Pasar a una mesa" on an order with no table (a bar tab): the floor picks the free
   * table, as "Cambiar de mesa" does. Left out: the button is not shown (no `pos.sell`).
   */
  onSeat?: ((order: Order) => void) | undefined;
  /** Whether the floor has a free table to seat it on (the button is greyed otherwise). */
  hasFreeTable?: boolean;
}

/**
 * What a tap on the floor opens, read from the live floor so it follows the table while it is
 * open: a free table says so; a table with one order shows its order card; a table with
 * several asks which; an order with no table shows its card.
 */
export function FloorSheet({
  picked,
  floorTables,
  elsewhere,
  now,
  who,
  weightItems,
  onClose,
  onOrder,
  onSeat,
  hasFreeTable = false,
}: FloorSheetProps) {
  const pos = usePosContext();
  const mayPay = pos !== null && hasPermission(pos.permissions, 'pos.pay');
  const floorTable =
    picked?.kind === 'table'
      ? floorTables.find(({ table }) => table.id === picked.tableId)
      : undefined;
  // The card is only for an order with no table (#1166): a table's one order opens the order
  // screen from the tile, and its sheet only asks which of several.
  const order =
    picked?.kind === 'order' ? elsewhere.find((each) => each.id === picked.orderId) : undefined;
  // The order is gone (paid on another device, then pulled): close, so it does not reopen by
  // itself if the same order comes back. A table that has fewer than two orders left while
  // its chooser was open has nothing to choose: close too, never turn it into a card.
  const gone =
    picked !== null &&
    order === undefined &&
    (picked.kind === 'order' || floorTable === undefined || floorTable.orders.length < 2);
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (picked === null || gone) return null;

  if (order !== undefined) {
    return (
      <Sheet
        title={orderTitle(order)}
        onClose={onClose}
        footer={
          order.status !== 'open' ? undefined : (
            <>
              <button
                type="button"
                className={`btn ${mayPay ? 'btn-outline' : 'btn-primary'} btn-pos btn-block`}
                onClick={() => {
                  onOrder({
                    orderId: order.id,
                    tableId: order.table_id ?? null,
                    tableLabel: order.table_label ?? null,
                  });
                }}
              >
                {S.pos.floor.continueOrder}
              </button>
              {mayPay && order.totals.due > 0 && (
                // #1136: the cashier's way to the pay sheet in one tap, without the order screen.
                <button
                  type="button"
                  className="btn btn-primary btn-pos btn-block"
                  onClick={() => {
                    onOrder({
                      orderId: order.id,
                      tableId: order.table_id ?? null,
                      tableLabel: order.table_label ?? null,
                      pay: true,
                    });
                  }}
                >
                  {/* The part the pay sheet opens on, not the whole table (#1164). */}
                  {/* TODO: #1629 name a split by origin's check ("Mesa 1") here too. */}
                  {S.pos.pay.button} {formatCentavos(payTarget(order).due)}
                  {payTarget(order).part !== null && ` · ${payTarget(order).part}`}
                </button>
              )}
            </>
          )
        }
      >
        {onSeat !== undefined && order.status === 'open' && (
          <div className="pos-seat">
            <button
              type="button"
              className="btn btn-outline btn-pos btn-block"
              data-testid="seat-order"
              disabled={!hasFreeTable}
              onClick={() => {
                onSeat(order);
              }}
            >
              <Icon name="tables" />
              {S.pos.floor.seat.button}
            </button>
            {!hasFreeTable && <p className="pos-field-hint">{S.pos.floor.seat.noFree}</p>}
          </div>
        )}
        <OrderDetail order={order} now={now} who={who} weightItems={weightItems} />
      </Sheet>
    );
  }
  if (floorTable === undefined) return null;
  const title = S.pos.orderTitle.table(floorTable.table.label);
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="pos-detail-empty">{S.pos.floor.chooseOrder}</p>
      <ul className="pos-card-list">
        {floorTable.orders.map((each) => (
          <li key={each.id}>
            <OrderCard
              order={each}
              now={now}
              who={who}
              onOpen={(chosen) => {
                // Picking one of the table's orders goes straight to it (#1166).
                onOrder({
                  orderId: chosen.id,
                  tableId: floorTable.table.id,
                  tableLabel: floorTable.table.label,
                });
              }}
            />
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
