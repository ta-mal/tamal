import { hasPermission, type Order } from '@tamal/api-client';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Floor, FloorTable } from '../../../local/queries';
import { useOrderCommands } from '../../../local/orderStore';
import { S } from '../../../strings';
import { BillSheet } from '../order/BillSheet';
import { TransferSheet } from '../order/TransferSheet';
import { usePosContext } from '../PosContext';
import { messageOf, type OrderTarget } from '../useOrderActions';
import { ActionsSheet } from './ActionsSheet';
import { servedTargets } from './kitchenWait';
import { undoStillApplies } from './tableActions';
import { useFloorBill } from './useFloorBill';
import { useJoinBills } from './useJoinBills';
import '../floorActions.css';

/** How long "Deshacer" stays offered (design 5.7). */
export const UNDO_MS = 5_000;

const D = S.pos.floor.done;
/** What Deshacer throws when the order is no longer as this tablet left it. */
const STALE = 'stale-undo';

/** #1543: a served mark waiting out its "Deshacer", with the tapper's own commands. */
interface Serving {
  timer: number;
  targets: ReturnType<typeof servedTargets>;
  by: NonNullable<ReturnType<typeof useOrderCommands>>;
}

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

  // #1543: "Lista para servir" hides the chip at once but saves the `served` mark only after
  // UNDO_MS, so a tap on the wrong table is taken back with "Deshacer" (a set-once fact has no
  // undo once written; Cocina's "Listo" works the same, #1425). Leaving the floor saves it. The
  // mark is saved with the commands of the person who tapped, kept at the tap: one who signs in
  // within the 5 s, or a lock that drops the floor's commands, neither takes it nor loses it.
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const serving = useRef(new Map<number, Serving>());
  const serial = useRef(0);
  const commitServe = useCallback(async ({ targets, by }: Serving) => {
    try {
      for (const t of targets) await by.markServed(t.orderId, t.lineIds);
      // Saved: the ids stay held, so the chip does not flicker back before the floor re-reads.
    } catch (error: unknown) {
      setFailure(messageOf(error));
      const ids = new Set(targets.flatMap((t) => t.lineIds));
      setHeld((all) => new Set([...all].filter((each) => !ids.has(each))));
    }
  }, []);
  useEffect(() => {
    const waiting = serving.current;
    return () => {
      for (const { timer, targets, by } of waiting.values()) {
        window.clearTimeout(timer);
        for (const t of targets) {
          void by.markServed(t.orderId, t.lineIds).catch(() => undefined);
        }
      }
      waiting.clear();
    };
  }, []);
  const serve = useCallback(
    (each: FloorTable) => {
      if (commands === null) return;
      const targets = servedTargets(each.orders, Date.now(), floor.stations ?? []);
      if (targets.length === 0) return;
      const ids = targets.flatMap((t) => t.lineIds);
      setHeld((all) => new Set([...all, ...ids]));
      serial.current += 1;
      const key = serial.current;
      const timer = window.setTimeout(() => {
        const waiting = serving.current.get(key);
        serving.current.delete(key);
        if (waiting !== undefined) void commitServe(waiting);
      }, UNDO_MS);
      serving.current.set(key, { timer, targets, by: commands });
      say({
        text: S.pos.kitchen.served(each.table.label),
        undo: () => {
          const waiting = serving.current.get(key);
          if (waiting === undefined) return Promise.reject(new Error(STALE));
          window.clearTimeout(waiting.timer);
          serving.current.delete(key);
          const gone = new Set(ids);
          setHeld((all) => new Set([...all].filter((one) => !gone.has(one))));
          return Promise.resolve();
        },
      });
    },
    [commands, floor.stations, commitServe, say],
  );

  /** The new table was tapped while "Cambiar de mesa" is picking. */
  const moveTo = useCallback(
    (target: FloorTable) => {
      const from = moving;
      if (from === null || commands === null || target.orders.length > 0) return;
      setMoving(null);
      const fromTable = from.order.table_id;
      commands.moveTable(from.order.id, target.table.id).then(
        () => {
          say({
            text: D.moved(from.label, target.table.label),
            undo: async () => {
              // Another tablet moved or closed it meanwhile: its change stays.
              const now = latest.current.find((each) => each.id === from.order.id);
              if (!undoStillApplies(now, { tableId: target.table.id })) throw new Error(STALE);
              if (fromTable != null) await commands.moveTable(from.order.id, fromTable);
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
          <span>{S.pos.floor.pick.bar(moving.label)}</span>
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
    node,
    join: joiner.join,
    bandOf: joiner.bandOf,
    /** #1543: "Lista para servir" tapped, and the lines waiting out its "Deshacer". */
    serve: canSell ? serve : undefined,
    held,
  };
}
