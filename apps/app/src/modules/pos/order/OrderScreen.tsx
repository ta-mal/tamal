import {
  hasPermission,
  type MenuItem,
  type Order,
  type OrderLine,
  type PosSettings,
  type Station,
} from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useServices } from '../../../app/services';
import { type Menu, q } from '../../../local/index';
import { useLocal } from '../../../local/react';
import { usePermissions } from '../../../session/useSession';
import { es, formatCentavos } from '../../../strings';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../../../ui/Sheet';
import { EmptyState, ErrorState, LoadingState } from '../../../ui/States';
import { POS_CHOICES, SEATS_MAX } from '../config';
import { useWho } from '../hooks';
import { liveLines } from '../orders';
import { ItemSheet, type ItemSheetTarget } from './ItemSheet';
import { pieces, qtyOf, sentLines, unsentByItem, unsentRows } from './lines';
import { MenuPane } from './MenuPane';
import { isAvailable } from './menu';
import { needsChoice, rulesOf } from './modifiers';
import { OrderHeader, useLeaveOrder } from './OrderHeader';
import {
  type LaterStep,
  type TicketContext,
  TicketFoot,
  type TicketHandlers,
  TicketLines,
} from './Ticket';
import { type LineDraft, useOrderActions } from './useOrderActions';
import '../floor.css';
import '../order.css';

/**
 * An order (#165): the menu on one side, its ticket on the other (under the menu, behind a
 * bar, where there is room for one). It reads the order and the menu from the local database
 * and changes the order only through `usePos()`, so it is the same with no network.
 *
 * It stops where the next tickets start: sending to the kitchen (#166), voids and discounts
 * (#168, #169), the bill and payment (#172, #173) have their buttons and say they are not
 * built yet (`POS_CHOICES.laterSteps`).
 */
export function OrderScreen() {
  const { orderId = '' } = useParams();
  // Another order is another screen: nothing typed or opened for one carries over.
  return <OrderRoute key={orderId} orderId={orderId} />;
}

function OrderRoute({ orderId }: { orderId: string }) {
  const order = useLocal(q.order(orderId));
  const menu = useLocal(q.menu());
  const stations = useLocal(q.stations());
  const settings = useLocal(q.settings());
  const leave = useLeaveOrder(order.data);
  const back = <Button onClick={leave}>{es.pos.orderState.backToFloor}</Button>;

  const failed = order.error ?? menu.error;
  if (failed === null && order.data?.status === 'open' && menu.data !== undefined) {
    return (
      <OrderBody
        order={order.data}
        menu={menu.data}
        stations={stations.data ?? NO_STATIONS}
        settings={settings.data ?? null}
      />
    );
  }
  return (
    <>
      <OrderHeader
        order={order.data ?? null}
        fallbackTitle={es.pos.orderState.title}
        onBack={leave}
      />
      {failed !== null ? (
        <ErrorState
          onRetry={() => {
            void order.refetch();
            void menu.refetch();
          }}
        />
      ) : order.data === undefined || menu.data === undefined ? (
        <LoadingState />
      ) : order.data === null ? (
        <EmptyState icon="receipt" title={es.pos.orderState.missingTitle} action={back}>
          {es.pos.orderState.missingBody}
        </EmptyState>
      ) : (
        <EmptyState icon="receipt" title={es.pos.orderState.closedTitle} action={back}>
          {es.pos.orderState.closedBody}
        </EmptyState>
      )}
    </>
  );
}

const NO_STATIONS: readonly Station[] = [];

interface OrderBodyProps {
  order: Order;
  menu: Menu;
  stations: readonly Station[];
  settings: PosSettings | null;
}

function OrderBody({ order, menu, stations, settings }: OrderBodyProps) {
  const { toasts } = useServices();
  const actions = useOrderActions(order);
  // Leaving waits for the taps already made: they decide whether the order is empty.
  const onLeave = useLeaveOrder(order, actions.settled);
  const who = useWho();
  const canPay = hasPermission(usePermissions(), 'pos.pay');

  const [target, setTarget] = useState<ItemSheetTarget | null>(null);
  const [ticketOpen, setTicketOpen] = useState(false);
  const [lineId, setLineId] = useState<string | null>(null);

  const rows = useMemo(() => unsentRows(order), [order]);
  const sent = useMemo(() => sentLines(order), [order]);
  const unsent = useMemo(() => unsentByItem(order), [order]);
  const stationNames = useMemo(
    () => new Map(stations.map((station) => [station.id, station.name])),
    [stations],
  );
  const context = useMemo<TicketContext>(
    () => ({ stations, settings, who, canPay }),
    [stations, settings, who, canPay],
  );
  // An order someone already paid towards takes no more dishes: the amounts were agreed.
  const locked = order.totals.paid > 0;
  const seats =
    POS_CHOICES.seats === 'byGuests' && order.table_id != null && (order.guests ?? 0) >= 2
      ? Math.min(order.guests ?? 0, SEATS_MAX)
      : 0;

  // What a message's button ("Nota") needs when it is tapped, a moment after it was drawn.
  const now = useRef({ rows, menu });
  useEffect(() => {
    now.current = { rows, menu };
  }, [rows, menu]);

  const targetOf = useCallback(
    (item: MenuItem, current: Menu, editing?: ItemSheetTarget['editing']): ItemSheetTarget => ({
      item,
      rules: rulesOf(item, current.modifierGroups),
      station: item.station_id == null ? null : (stationNames.get(item.station_id) ?? null),
      ...(editing === undefined ? {} : { editing }),
    }),
    [stationNames],
  );

  const edit = useCallback(
    (rowKey: string) => {
      const row = now.current.rows.find((each) => each.key === rowKey);
      if (row === undefined) return;
      const item = now.current.menu.items.find((each) => each.id === row.line.menu_item_id);
      if (item === undefined) {
        // The dish left the menu after it was ordered: it can be taken off, not changed.
        toasts.show({ text: es.pos.errors.item_unavailable, tone: 'error' });
        return;
      }
      setTarget(targetOf(item, now.current.menu, { rowKey, line: row.line }));
    },
    [toasts, targetOf],
  );

  // The message that offers "Nota" belongs to this screen: it leaves with it, so its button
  // is never left on the floor doing nothing.
  const said = useRef<number | null>(null);
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
      if (said.current !== null) toasts.dismiss(said.current);
    };
  }, [toasts]);

  /** Adds a dish and says so, with the way to its note and options one tap away. */
  const addAndSay = useCallback(
    async (draft: LineDraft, item: MenuItem, hasOptions: boolean) => {
      const row = await actions.add(draft);
      // Saved after the person left (a tap and the arrow at once): nothing to offer here.
      if (row === null || !onScreen.current) return;
      said.current = toasts.show({
        // How many the line has now: the third tap on a beer says "3 × Cerveza".
        text: es.pos.ticket.added(row.line.qty, item.name),
        action: {
          label: hasOptions ? es.pos.ticket.addExtras : es.pos.ticket.addNote,
          run: () => {
            edit(row.key);
          },
        },
      });
    },
    [actions, toasts, edit],
  );

  const tapItem = useCallback(
    (item: MenuItem) => {
      if (!isAvailable(item)) {
        toasts.show({ text: es.pos.menu.soldOutToast(item.name) });
        return;
      }
      if (locked) {
        toasts.show({ text: es.pos.ticket.locked });
        return;
      }
      const rules = rulesOf(item, menu.modifierGroups);
      if (needsChoice(rules) || (rules.length > 0 && !POS_CHOICES.oneTapWhenOptional)) {
        setTarget(targetOf(item, menu));
        return;
      }
      void addAndSay(
        { menuItemId: item.id, options: [], note: null, seat: null, qty: qtyOf(1) },
        item,
        rules.length > 0,
      );
    },
    [toasts, locked, menu, targetOf, addAndSay],
  );

  const later = useCallback(
    (step: LaterStep) => {
      toasts.show({ text: es.pos.ticket.later[step] });
    },
    [toasts],
  );

  const handlers = useMemo<TicketHandlers>(
    () => ({
      onStep: actions.step,
      onEdit: edit,
      onRemove: actions.remove,
      onLine: (line: OrderLine) => {
        setLineId(line.id);
      },
      onLater: later,
    }),
    [actions, edit, later],
  );

  // A new line is at the end of the ticket: bring it into view.
  const linesBox = useRef<HTMLDivElement>(null);
  const rowCount = useRef(rows.length);
  useEffect(() => {
    if (rows.length > rowCount.current) {
      linesBox.current?.scrollTo({ top: linesBox.current.scrollHeight });
    }
    rowCount.current = rows.length;
  }, [rows.length]);

  const line = sent.find((each) => each.id === lineId && each.void == null) ?? null;
  const announced = POS_CHOICES.laterSteps === 'announced';
  const nextStep: LaterStep = rows.length > 0 ? 'send' : canPay ? 'pay' : 'bill';
  const discountButton = announced && (
    <Button
      icon="percent"
      onClick={() => {
        later('discount');
      }}
    >
      {es.pos.ticket.discountAction}
    </Button>
  );
  const lines = <TicketLines sent={sent} rows={rows} context={context} handlers={handlers} />;
  const foot = <TicketFoot order={order} unsent={rows.length} canPay={canPay} onLater={later} />;

  return (
    <>
      <OrderHeader order={order} fallbackTitle={es.pos.orderState.title} onBack={onLeave} />
      <div className="pos-order">
        <MenuPane menu={menu} stations={stationNames} unsent={unsent} onTap={tapItem} />
        {/* Named "Cuenta" and nothing else: the folio under the title is not its name. */}
        <aside className="pos-ticket" aria-label={es.pos.ticket.title}>
          <div className="pos-ticket-head">
            <h2>
              {es.pos.ticket.title}
              <small className="pos-folio">{order.folio}</small>
            </h2>
            {discountButton}
          </div>
          <div className="pos-ticket-lines" ref={linesBox}>
            {lines}
          </div>
          {foot}
        </aside>
      </div>

      {/* Where the ticket does not fit beside the menu: its total, and the way to it. */}
      <div className="pos-orderbar">
        <button
          type="button"
          className="btn btn-lg pos-orderbar-sum"
          aria-haspopup="dialog"
          onClick={() => {
            setTicketOpen(true);
          }}
        >
          <span className="sr-only">{es.pos.ticket.see} </span>
          {rows.length > 0 ? (
            <span className="pill pill-pending">{es.pos.unsent(rows.length)}</span>
          ) : (
            <span className="pos-orderbar-count">
              {es.pos.ticket.pieces(pieces(liveLines(order)))}
            </span>
          )}
          <span className="num">{formatCentavos(order.totals.total)}</span>
        </button>
        {announced && (
          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={() => {
              later(nextStep);
            }}
          >
            <Icon name={nextStep === 'send' ? 'send' : nextStep === 'pay' ? 'cash' : 'receipt'} />
            {nextStep === 'send'
              ? es.pos.ticket.sendCount(rows.length)
              : nextStep === 'pay'
                ? es.pos.ticket.pay
                : es.pos.ticket.askBill}
          </button>
        )}
      </div>

      <Sheet
        open={ticketOpen}
        onClose={() => {
          setTicketOpen(false);
        }}
        title={es.pos.ticket.title}
        subtitle={order.folio}
        footer={foot}
      >
        {discountButton !== false && <div className="pos-sheet-tools">{discountButton}</div>}
        <div className="pos-sheet-lines">{lines}</div>
      </Sheet>

      <Sheet
        open={line !== null}
        onClose={() => {
          setLineId(null);
        }}
        title={line === null ? '' : es.pos.ticket.lineTitle(line.qty, line.name)}
        {...(line?.sent_at == null
          ? {}
          : {
              subtitle: es.pos.ticket.lineSubtitle(
                es.pos.ticket.sentTo(
                  line.station_id == null ? null : (stationNames.get(line.station_id) ?? null),
                  es.pos.clock(line.sent_at),
                ),
                formatCentavos(line.amounts.gross),
              ),
            })}
      >
        {line !== null && (
          <ul className="row-list">
            <li>
              <button
                type="button"
                className="row-link"
                onClick={() => {
                  setLineId(null);
                  if (locked) toasts.show({ text: es.pos.ticket.locked });
                  else actions.repeat(line);
                }}
              >
                <span className="row-icon">
                  <Icon name="repeat" />
                </span>
                <span className="row-text">
                  <b>{es.pos.ticket.repeat}</b>
                  <small>{es.pos.ticket.repeatHint}</small>
                </span>
              </button>
            </li>
            {announced && (
              <>
                <li>
                  <button
                    type="button"
                    className="row-link"
                    onClick={() => {
                      setLineId(null);
                      later('discount');
                    }}
                  >
                    <span className="row-icon">
                      <Icon name="percent" />
                    </span>
                    <span className="row-text">
                      <b>{es.pos.ticket.lineDiscount}</b>
                    </span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="row-link pos-row-danger"
                    onClick={() => {
                      setLineId(null);
                      later('void');
                    }}
                  >
                    <span className="row-icon">
                      <Icon name="trash" />
                    </span>
                    <span className="row-text">
                      <b>{es.pos.ticket.voidLine}</b>
                    </span>
                  </button>
                </li>
              </>
            )}
          </ul>
        )}
      </Sheet>

      <ItemSheet
        target={target}
        seats={seats}
        onSubmit={(draft, submitted) => {
          setTarget(null);
          if (submitted.editing === undefined) {
            void addAndSay(draft, submitted.item, submitted.rules.length > 0);
          } else {
            void actions.change(submitted.editing.rowKey, draft);
          }
        }}
        onRemove={(rowKey) => {
          setTarget(null);
          actions.remove(rowKey);
        }}
        onClose={() => {
          setTarget(null);
        }}
      />
    </>
  );
}
