import { hasPermission, type Order } from '@tamal/api-client';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Floor, FloorTable } from '../../../local/queries';
import { mayHandOverAll } from '../../../local/handOverAll';
import { useOrderCommands } from '../../../local/orderStore';
import { S } from '../../../strings';
import { BillSheet } from '../order/BillSheet';
import { TransferSheet } from '../order/TransferSheet';
import { usePosContext } from '../PosContext';
import { messageOf, type OrderTarget } from '../useOrderActions';
import { ActionsSheet } from './ActionsSheet';
import { servedTargets } from './kitchenWait';
import { createServeQueue } from './serveQueue';
import { undoStillApplies } from './tableActions';
import { useFloorBill } from './useFloorBill';
import { useJoinBills } from './useJoinBills';
import '../floorActions.css';

/** How long "Deshacer" stays offered (design 5.7). */
export const UNDO_MS = 5_000;

const D = S.pos.floor.done;
/** What Deshacer throws when the order is no longer as this tablet left it. */
const STALE = 'stale-undo';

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
  onOrder,
}: {
  floor: Floor;
  who: (staffId: string) => string | null;
  weightItems: ReadonlySet<string> | undefined;
  onOrder: (target: OrderTarget) => void;
}) {
  const pos = usePosContext();
  const commands = useOrderCommands();
  const canSell = pos !== null && hasPermission(pos.permissions, 'pos.sell');
  const [tableId, setTableId] = useState<string | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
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
  // before the floor re-reads; a failed one's are let go and the error shows.
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const release = useCallback((ids: readonly string[]) => {
    const gone = new Set(ids);
    setHeld((all) => new Set([...all].filter((one) => !gone.has(one))));
  }, []);
  const [queue] = useState(() =>
    createServeQueue((error, targets) => {
      setFailure(messageOf(error));
      release(targets.flatMap((t) => t.lineIds));
    }, UNDO_MS),
  );
  useEffect(
    () => () => {
      queue.flush();
    },
    [queue],
  );
  const serve = useCallback(
    (each: FloorTable) => {
      if (commands === null) return;
      const targets = servedTargets(each.orders, Date.now(), floor.stations ?? [], floor.kitchen);
      if (targets.length === 0) return;
      const ids = targets.flatMap((t) => t.lineIds);
      setHeld((all) => new Set([...all, ...ids]));
      const key = queue.hold(targets, commands);
      say({
        text: S.pos.kitchen.served(each.table.label),
        undo: () => {
          if (!queue.undo(key)) return Promise.reject(new Error(STALE));
          release(ids);
          return Promise.resolve();
        },
      });
    },
    [commands, floor.stations, floor.kitchen, queue, release, say],
  );

  /** The new table was tapped while "Cambiar de mesa" is picking. */
  const moveTo = useCallback(
    (target: FloorTable) => {
      const from = moving;
      if (from === null || commands === null || target.orders.length > 0) return;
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
      await commands.changeWaiter(order.id, staffId);
      setTableId(null);
      const label = floorTable?.table.label ?? '';
      say({
        text: D.handed(label, name),
        undo: async () => {
          const now = latest.current.find((each) => each.id === order.id);
          if (!undoStillApplies(now, { staffId })) throw new Error(STALE);
          await commands.changeWaiter(order.id, before);
        },
      });
    },
    [commands, floorTable, say],
  );

  /**
   * #1718 "pasar-todas": every open order of a waiter to another, each its own hand-over (the
   * same `changeWaiter`, so the server checks each as one). An order another tablet took from the
   * holder meanwhile is left as it is. "Deshacer" hands back those still with the new waiter.
   */
  const handOverAll = useCallback(
    async (orders: readonly Order[], staffId: string, name: string) => {
      if (commands === null) return;
      const handed: { id: string; before: string }[] = [];
      let failed: unknown = null;
      for (const order of orders) {
        const now = latest.current.find((each) => each.id === order.id);
        if (now?.assigned_to !== order.assigned_to) continue;
        try {
          await commands.changeWaiter(order.id, staffId);
          handed.push({ id: order.id, before: order.assigned_to });
        } catch (error: unknown) {
          failed ??= error;
        }
      }
      if (handed.length === 0) {
        throw new Error(failed === null ? D.changedMeanwhile : messageOf(failed));
      }
      setTableId(null);
      if (failed !== null) setFailure(messageOf(failed));
      say({
        text: D.handedAll(handed.length, name),
        undo: async () => {
          let stale = false;
          for (const { id, before } of handed) {
            const now = latest.current.find((each) => each.id === id);
            if (!undoStillApplies(now, { staffId })) {
              stale = true;
              continue;
            }
            await commands.changeWaiter(id, before);
          }
          if (stale) throw new Error(STALE);
        },
      });
    },
    [commands, say],
  );
  const me = pos?.staffId ?? null;
  const permissions = pos?.permissions;
  const mayHandAll = useCallback(
    (holder: string) =>
      me !== null && permissions !== undefined && mayHandOverAll(permissions, me, holder),
    [me, permissions],
  );

  const act = useCallback(
    (action: 'bill' | 'split' | 'move' | 'merge', order: Order) => {
      if (floorTable === null) return;
      setTableId(null);
      if (action === 'bill') bill.show(order);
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
    [floorTable, bill, onOrder],
  );

  const billOrder = allOrders.find((each) => each.id === bill.shown) ?? null;
  const joinOrder = allOrders.find((each) => each.id === joining) ?? null;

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
          onHandOverAll={handOverAll}
          onClose={closeSheet}
        />
      )}
      {billOrder !== null && (
        <BillSheet
          order={billOrder}
          weightItems={weightItems}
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
          onMerge={async (target, authorizer) => {
            await commands.mergeOrders(joinOrder.id, target.id, authorizer);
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
                      setFailure(
                        error instanceof Error && error.message === STALE
                          ? D.changedMeanwhile
                          : messageOf(error),
                      );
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
    held,
  };
}
