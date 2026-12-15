import type { Order } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { FloorTable } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { counts } from '../order/lines';
import { minutesOpen, orderTitle, stageOf } from '../orders';
import type { OrderTarget } from '../useOrderActions';
import { parseGuests } from './floor';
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
}

/**
 * A modal over the floor: the browser's own `<dialog>`, so the floor behind cannot be reached
 * while it is open, focus goes in and comes back on close, and Escape closes it. It is only
 * mounted while something is shown.
 */
export function Sheet({ title, subtitle, onClose, children, footer }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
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
          <dd>{formatCentavos(order.totals.due)}</dd>
        </div>
      </dl>
    </article>
  );
}

/** A free table: say so, ask how many people (optional), and open its order. */
function FreeTableSheet({
  title,
  floorTable,
  onClose,
  onOrder,
}: {
  title: string;
  floorTable: FloorTable;
  onClose: () => void;
  onOrder: (target: OrderTarget) => void;
}) {
  const [typed, setTyped] = useState('');
  const fieldId = useId();
  const read = parseGuests(typed);
  const open = () => {
    if (!read.ok) return;
    onOrder({
      orderId: null,
      tableId: floorTable.table.id,
      tableLabel: floorTable.table.label,
      guests: read.guests,
    });
  };
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-pos btn-block"
          disabled={!read.ok}
          onClick={open}
        >
          {S.pos.floor.openOrder}
        </button>
      }
    >
      <p className="pos-free-body">
        {S.pos.floor.freeTableBody}
        {floorTable.table.seats != null && ` ${S.pos.floor.seats(floorTable.table.seats)}.`}
      </p>
      <div className="field pos-guests">
        <label htmlFor={fieldId}>{S.pos.floor.guestsLabel}</label>
        <input
          id={fieldId}
          inputMode="numeric"
          autoComplete="off"
          value={typed}
          aria-invalid={!read.ok}
          aria-describedby={read.ok ? undefined : `${fieldId}-e`}
          onChange={(e) => {
            setTyped(e.target.value);
          }}
          onKeyDown={(e) => {
            // Enter on the tablet keyboard opens the order, as the button does.
            if (e.key !== 'Enter') return;
            e.preventDefault();
            open();
          }}
        />
        {!read.ok && (
          <p id={`${fieldId}-e`} role="alert" className="pos-detail-empty">
            {S.pos.floor.guestsBad}
          </p>
        )}
      </div>
    </Sheet>
  );
}

export type Picked =
  { kind: 'table'; tableId: string; orderId: string | null } | { kind: 'order'; orderId: string };

interface FloorSheetProps {
  picked: Picked | null;
  floorTables: readonly FloorTable[];
  elsewhere: readonly Order[];
  now: number;
  who: (staffId: string) => string | null;
  /** The dishes sold by weight, so a line of "2" reads "2 kg" (#749). */
  weightItems?: ReadonlySet<string> | undefined;
  onPickOrder: (orderId: string) => void;
  onBack: () => void;
  onClose: () => void;
  /** "Abrir pedido" on a free table, "Seguir pedido" on an order: go to the order screen. */
  onOrder: (target: OrderTarget) => void;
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
  onPickOrder,
  onBack,
  onClose,
  onOrder,
}: FloorSheetProps) {
  const floorTable =
    picked?.kind === 'table'
      ? floorTables.find(({ table }) => table.id === picked.tableId)
      : undefined;
  let order: Order | undefined;
  if (picked?.kind === 'order') {
    order = elsewhere.find((each) => each.id === picked.orderId);
  } else if (picked !== null && floorTable !== undefined) {
    const { orders } = floorTable;
    // The one order of the table, even when the table was free (or had two) when it was tapped.
    order =
      orders.find((each) => each.id === picked.orderId) ??
      (orders.length === 1 ? orders[0] : undefined);
  }
  // The table or the order is gone (paid on another device, then pulled): close, so it does
  // not reopen by itself if the same order comes back.
  const gone = picked !== null && floorTable === undefined && order === undefined;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (picked === null || gone) return null;

  if (order !== undefined) {
    const canGoBack = floorTable !== undefined && floorTable.orders.length > 1;
    return (
      <Sheet
        title={orderTitle(order)}
        onClose={onClose}
        footer={
          order.status !== 'open' ? undefined : (
            <button
              type="button"
              className="btn btn-primary btn-pos btn-block"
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
          )
        }
      >
        {canGoBack && (
          <button type="button" className="pos-back" onClick={onBack}>
            {S.pos.floor.back}
          </button>
        )}
        <OrderDetail order={order} now={now} who={who} weightItems={weightItems} />
      </Sheet>
    );
  }
  if (floorTable === undefined) return null;
  const title = S.pos.orderTitle.table(floorTable.table.label);
  if (floorTable.orders.length === 0) {
    return (
      <FreeTableSheet title={title} floorTable={floorTable} onClose={onClose} onOrder={onOrder} />
    );
  }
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
                onPickOrder(chosen.id);
              }}
            />
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
