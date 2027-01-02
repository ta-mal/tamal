import { hasPermission, type Order } from '@tamal/api-client';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Floor, FloorTable } from '../../../local/queries';
import { mayHandOverAll } from '../../../local/handOverAll';
import { handOverCounts } from '../../../local/handOverTipRule';
import { dropHeldServe, PAGE, putHeldServe } from '../../../local/heldServes';
import { useOrderCommands } from '../../../local/orderStore';
import { localDb } from '../../../local/store';
import { S } from '../../../strings';
import { orderTitle } from '../orders';
import { BillSheet } from '../order/BillSheet';
import { GuestsSheet } from '../order/GuestsSheet';
import { TransferSheet } from '../order/TransferSheet';
import { usePosContext } from '../PosContext';
import { messageOf, type OrderTarget } from '../useOrderActions';
import { ActionsSheet } from './ActionsSheet';
import { handOverAll as handAll, STALE, undoFailure } from './handAll';
import { servedTargets } from './kitchenWait';
import { handedToast } from './tipRuleText';
import { stampNow } from '../../../local/serverClock';
import { createServeQueue, servedIds, untakenTargets } from './serveQueue';
import { undoStillApplies } from './tableActions';
import type { HeldSend } from './heldAge';
import { seatable } from './tableMarkView';
import { useFloorBill } from './useFloorBill';
import { useSendHeld } from './useSendHeld';
import { useJoinBills } from './useJoinBills';
import '../floorActions.css';

/** How long "Deshacer" stays offered (design 5.7). */
export const UNDO_MS = 5_000;

const D = S.pos.floor.done;

interface Toast {
  text: string;
  undo?: () => Promise<void>;
}

/**
 * #1242 (design 08 sections 3 and 5.7): everything a table's actions need, so the floor only has
 * to say which tile was pressed. Move and hand over keep the commands, permissions and history of
 * the order screen (`moveTable`, `changeWaiter`, `mergeOrders`); "Deshacer" is another one of the
 * same commands, so it is a new fact that merges like any other and works with no network.
 */
export function useFloorActions({
  floor,
  who,
  weightItems,
  offMenuItems,
  onOrder,
}: {
  floor: Floor;
  who: (staffId: string) => string | null;
  weightItems: ReadonlySet<string> | undefined;
  /** #1930: the hidden "Fuera de menú" items, for the bill's rows. */
  offMenuItems?: ReadonlySet<string> | undefined;
  onOrder: (target: OrderTarget) => void;
}) {
  const pos = usePosContext();
  const commands = useOrderCommands();
  const canSell = pos !== null && hasPermission(pos.permissions, 'pos.sell');
  const [tableId, setTableId] = useState<string | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
  const [guesting, setGuesting] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ order: Order; label: string } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const bill = useFloorBill();
  const joiner = useJoinBills(setJoining);

  const allOrders = useMemo(
    () => [
      ...floor.areas.flatMap((area) => area.tables.flatMap((each) => each.orders)),
      ...floor.elsewhere,
    ],
    [floor],
  );
  // What Deshacer checks when it runs, 5 s after the change: the floor as it is by then.
  const latest = useRef(allOrders);
  latest.current = allOrders;
  const floorTable: FloorTable | null = useMemo(
    () =>
      floor.areas.flatMap((area) => area.tables).find((each) => each.table.id === tableId) ?? null,
    [floor, tableId],
  );
  // Another tablet closed the table while its sheet was up: forget it, so that seating it again
  // does not bring the sheet back by itself.
  useEffect(() => {
    if (tableId !== null && (floorTable === null || floorTable.orders.length === 0)) {
      setTableId(null);
    }
  }, [tableId, floorTable]);
  const closeSheet = useCallback(() => {
    setTableId(null);
  }, []);

  // The toast leaves by itself; a new one restarts the clock.
  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => {
      setToast(null);
    }, UNDO_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [toast]);

  const open = useCallback((each: FloorTable) => {
    setFailure(null);
    setTableId(each.table.id);
  }, []);

  const say = useCallback((next: Toast) => {
    setFailure(null);
    setToast(next);
  }, []);

  // #1543: "Lista para servir" hides the chip at once; `serveQueue` saves the `served` mark after
  // UNDO_MS with the tapper's own commands, so "Deshacer" can take back a wrong tap. Leaving the
  // floor saves what waits. A saved mark's ids stay held, so the chip does not flicker back
  // before the floor re-reads; a failed one's are let go and the error shows. #1762: each tap is
  // written down in the tablet's database before the chip goes, so a tablet that closes within
  // the 5 s saves it when it opens again (`HeldServes`). `taken`: the same ids from the tap on,
  // so a second tap before the chip goes (while written down, or before the redraw) marks
  // nothing again, and one on a ticket that turned ready meanwhile marks only that ticket.
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const taken = useRef(new Set<string>());
  const release = useCallback((ids: readonly string[]) => {
    const gone = new Set(ids);
    for (const id of ids) taken.current.delete(id);
    setHeld((all) => new Set([...all].filter((one) => !gone.has(one))));
  }, []);
  // The device of the person at the tap, read when the tap is written down.
  const device = useRef('');
  device.current = pos?.deviceId ?? '';
  const [queue] = useState(() =>
    createServeQueue(
      (error, targets) => {
        setFailure(messageOf(error));
        release(targets.flatMap(servedIds));
      },
      UNDO_MS,
      stampNow,
      {
        put: (mark) => putHeldServe(localDb, { ...mark, device: device.current }),
        drop: (id) => dropHeldServe(localDb, id),
      },
      PAGE,
    ),
  );
  useEffect(
    () => () => {
      queue.flush();
    },
    [queue],
  );
  const serveNow = useCallback(
    async (each: FloorTable) => {
      if (commands === null || pos === null) return;
      const targets = untakenTargets(
        // TM-2153: the kitchen marks are stamped on the tablets' stamping clock
        servedTargets(each.orders, stampNow(), floor.stations ?? [], floor.kitchen),
        taken.current,
      );
      if (targets.length === 0) return;
      // #1605: with the REHACERs it serves, so a Rehacer made after this tap still counts.
      // TODO: #1792 hold ids per order and kind (line or remake), and a test of this hold.
      const ids = targets.flatMap(servedIds);
      for (const id of ids) taken.current.add(id);
      // Written down before the chip goes (#1762); `hold` never throws.
      const key = await queue.hold(targets, commands, pos.staffId);
      setHeld((all) => new Set([...all, ...ids]));
      say({
        text: S.pos.kitchen.served(each.table.label),
        undo: async () => {
          // TODO: #1801 a refused undo whose tap was saved anyway should say it stayed served.
          if (!(await queue.undo(key))) throw new Error(STALE);
          release(ids);
        },
      });
    },
    [commands, pos, floor.stations, floor.kitchen, queue, release, say],
  );
  const serve = useCallback(
    (each: FloorTable) => {
      void serveNow(each);
    },
    [serveNow],
  );
  // TM-2169: "Mandar 1 en espera" sends the held dishes of a table whose sent dishes are all done.
  const sendHeldNow = useSendHeld({ commands, say, fail: setFailure });
  const sendHeld = useCallback(
    (each: FloorTable, targets: HeldSend[]) => {
      void sendHeldNow(each, targets);
    },
    [sendHeldNow],
  );

  /** The new table was tapped while "Cambiar de mesa" is picking. */
  const moveTo = useCallback(
    (target: FloorTable) => {
      const from = moving;
      if (from === null || commands === null || !seatable(target)) return;
      setMoving(null);
      // What "Deshacer" puts back is the order as this tablet has it now, not when the pick
      // started: another tablet may have moved it meanwhile (skeptic round 1).
      const current = latest.current.find((each) => each.id === from.order.id) ?? from.order;
      const fromTable = current.table_id;
      const fromChannel = current.channel;
      commands.moveTable(from.order.id, target.table.id).then(
        () => {
          say({
            // The label is the one the pick bar showed: a tab's name, or a table's number.
            text:
              from.order.table_id == null
                ? S.pos.floor.seat.done(from.label, target.table.label)
                : D.moved(from.label, target.table.label),
            undo: async () => {
              // Another tablet moved or closed it meanwhile: its change stays.
              const now = latest.current.find((each) => each.id === from.order.id);
              if (!undoStillApplies(now, { tableId: target.table.id })) throw new Error(STALE);
              // #1693: a bar tab goes back to having no table, with the channel it had.
              if (fromTable == null) await commands.leaveTable(from.order.id, fromChannel);
              else await commands.moveTable(from.order.id, fromTable);
            },
          });
        },
        (error: unknown) => {
          setFailure(messageOf(error));
        },
      );
    },
    [moving, commands, say],
  );

  /**
   * #1693: "Pasar a una mesa" on the card of an order with no table: the floor picks the free
   * table, as "Cambiar de mesa" does for a table (design 5.7), so a bar tab sits down in 3 taps.
   */
  const seat = useCallback((order: Order) => {
    setFailure(null);
    const name = order.name?.trim() ?? '';
    setMoving({ order, label: name === '' ? S.pos.floor.seat.unnamed(order.folio) : name });
  }, []);

  const handOver = useCallback(
    async (order: Order, staffId: string, name: string) => {
      if (commands === null) return;
      const before = order.assigned_to;
      // #1806: what the toast says about tips, read from the order as it is just before the change
      const text = handedToast(
        latest.current.find((each) => each.id === order.id) ?? order,
        { permissions: pos?.permissions ?? [], me: pos?.staffId ?? null, who },
        { to: staffId, name, label: floorTable?.table.label ?? '' },
      );
      await commands.changeWaiter(order.id, staffId);
      setTableId(null);
      say({
        text,
        undo: async () => {
          const now = latest.current.find((each) => each.id === order.id);
          if (!undoStillApplies(now, { staffId })) throw new Error(STALE);
          await commands.changeWaiter(order.id, before);
        },
      });
    },
    [commands, floorTable, say, pos, who],
  );

  /** #1718 "pasar-todas": every open order of a waiter to another (`handAll.handOverAll`). */
  const handOverAll = useCallback(
    async (orders: readonly Order[], staffId: string, name: string) => {
      if (commands === null) return;
      await handAll(
        {
          current: () => latest.current,
          changeWaiter: (orderId, to) => commands.changeWaiter(orderId, to),
          say,
          setFailure,
          close: () => {
            setTableId(null);
          },
          counts: (order, to) =>
            handOverCounts(order, pos?.permissions ?? [], pos?.staffId ?? null, to),
        },
        orders,
        staffId,
        name,
      );
    },
    [commands, say, pos],
  );
  const me = pos?.staffId ?? null;
  const permissions = pos?.permissions;
  const mayHandAll = useCallback(
    (holder: string) =>
      me !== null && permissions !== undefined && mayHandOverAll(permissions, me, holder),
    [me, permissions],
  );

  const act = useCallback(
    (action: 'free' | 'bill' | 'split' | 'move' | 'merge' | 'guests', order: Order) => {
      if (floorTable === null) return;
      setTableId(null);
      if (action === 'guests') {
        // TM-2172: the count of people, set from the table's actions (any seller, any waiter's table).
        setFailure(null);
        setGuesting(order.id);
      } else if (action === 'free') {
        // #1922 (proposed, "liberar-mesa"): the empty bill is cancelled as a release. Nothing is
        // lost, so there is no Deshacer: a tap on the free table opens it again.
        const label = S.pos.release.done(S.pos.orderTitle.table(floorTable.table.label));
        commands?.releaseTable(order.id).then(
          () => {
            say({ text: label });
          },
          (error: unknown) => {
            setFailure(messageOf(error));
          },
        );
      } else if (action === 'bill') bill.show(order);
      else if (action === 'split') {
        onOrder({
          orderId: order.id,
          tableId: floorTable.table.id,
          tableLabel: floorTable.table.label,
          split: true,
        });
      } else if (action === 'move') {
        setMoving({ order, label: floorTable.table.label });
      } else setJoining(order.id);
    },
    [floorTable, bill, onOrder, commands, say],
  );

  const billOrder = allOrders.find((each) => each.id === bill.shown) ?? null;
  const joinOrder = allOrders.find((each) => each.id === joining) ?? null;
  const guestOrder = allOrders.find((each) => each.id === guesting) ?? null;

  const undo = toast?.undo;
  const node: ReactNode = (
    <>
      {moving !== null && (
        <div className="pos-pickbar" role="status" data-testid="pick-bar">
          <span>
            {moving.order.table_id == null
              ? S.pos.floor.seat.bar(moving.label)
              : S.pos.floor.pick.bar(moving.label)}
          </span>
          <button
            type="button"
            className="btn btn-outline btn-pos"
            onClick={() => {
              setMoving(null);
            }}
          >
            {S.pos.floor.pick.cancel}
          </button>
        </div>
      )}
      {failure !== null && (
        <p className="pos-ticket-error" role="alert">
          <span>{failure}</span>
        </p>
      )}
      {floorTable !== null && floorTable.orders.length > 0 && (
        <ActionsSheet
          floorTable={floorTable}
          floor={floor}
          canSell={canSell}
          who={who}
          onAct={act}
          onHandOver={handOver}
          mayHandAll={mayHandAll}
          me={me}
          permissions={permissions ?? []}
          onHandOverAll={handOverAll}
          onClose={closeSheet}
        />
      )}
      {guestOrder !== null && commands !== null && (
        <GuestsSheet
          guests={guestOrder.guests ?? null}
          onChoose={(next) => {
            commands.setGuests(guestOrder.id, next).catch((error: unknown) => {
              setFailure(messageOf(error));
            });
          }}
          onClose={() => {
            setGuesting(null);
          }}
        />
      )}
      {billOrder !== null && (
        <BillSheet
          order={billOrder}
          weightItems={weightItems}
          offMenuItems={offMenuItems}
          note={bill.note}
          busy={bill.busy}
          printLabel={bill.held ? S.pos.floor.actions.printAnyway : undefined}
          onPrintAgain={() => {
            void bill.again(billOrder.id);
          }}
          onClose={bill.close}
        />
      )}
      {joinOrder !== null && pos !== null && commands !== null && (
        <TransferSheet
          order={joinOrder}
          floor={floor}
          authority={pos.authority}
          canVoid={hasPermission(pos.permissions, 'pos.void')}
          canDiscount={hasPermission(pos.permissions, 'pos.discount')}
          initialMode="merge"
          onClose={() => {
            setJoining(null);
          }}
          onMove={async (target) => {
            await commands.moveTable(joinOrder.id, target);
          }}
          onWaiter={async (staffId) => {
            await commands.changeWaiter(joinOrder.id, staffId);
          }}
          onMerge={async (source, target, authorizer) => {
            await commands.mergeOrders(source.id, target.id, authorizer);
            // TM-2197: a join has no Deshacer, and the toast says so.
            const T = S.pos.transferSheet;
            say({ text: T.joinedToast(orderTitle(source), orderTitle(target)) });
          }}
        />
      )}
      <div className="pos-toasts is-sent" role="status" data-testid="floor-toast">
        {toast !== null && (
          <p className="pos-toast">
            {toast.text}
            {undo !== undefined && (
              <button
                type="button"
                className="pos-toast-action"
                onClick={() => {
                  setToast(null);
                  undo().then(
                    () => {
                      say({ text: D.undone });
                    },
                    (error: unknown) => {
                      setFailure(undoFailure(error));
                    },
                  );
                }}
              >
                {D.undo}
              </button>
            )}
          </p>
        )}
      </div>
    </>
  );
  return {
    open,
    moving: moving !== null,
    moveTo,
    /** #1693: seat an order with no table; undefined without `pos.sell`. */
    seat: canSell ? seat : undefined,
    node,
    join: joiner.join,
    bandOf: joiner.bandOf,
    /** #1543: "Lista para servir" tapped, and the lines waiting out its "Deshacer". */
    serve: canSell ? serve : undefined,
    /** TM-2169: "Mandar N en espera"; undefined without `pos.sell`. */
    sendHeld: canSell ? sendHeld : undefined,
    held,
  };
}
