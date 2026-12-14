import type { Location, MenuItem, ModifierGroup, Order, Table } from '@tamal/api-client';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { LocalDb, SqlStatement } from '../db/types';
import { type PosContextValue, usePosContext } from '../modules/pos/PosContext';
import {
  addLine,
  type Actor,
  type LineInput,
  openOrder,
  PosError,
  removeLine,
  replaceLine,
} from './orderDocs';
import { addPayment, type PaymentInput } from './paymentDocs';
import { type Catalog, readCatalog, readOrder, readPaymentShift } from './queries';
import { localDb, useSyncState } from './store';
import { localWrites, notifyWrite } from './writes';

export { PosError } from './orderDocs';

/**
 * The one way the POS writes an order on the device. Each command reads the order, applies a
 * rule of `orderDocs.ts` and saves the result, its place in `order_pending` and (for a new
 * order) the folio counter in ONE transaction, then tells the screens. It resolves once the
 * change is on the disk: nothing here waits for the network. Commands run one after the other,
 * so five fast taps on a dish count five.
 *
 * A screen gives ids and what the person chose, never a price, a name or an amount: those are
 * copied from the menu on the device. The sync engine pushes what `order_pending` lists
 * (`outbox.ts`); a change clears a refusal, so a corrected order goes again.
 */

export interface DishInput {
  menuItemId: string;
  /** Whole, from 1. Left out: 1. */
  qty?: number;
  options?: readonly { optionId: string; qty?: number }[];
  note?: string | null;
  seat?: number | null;
}

export interface OrderCommands {
  /**
   * `orderId` null: opens the order of `tableId` (no table: takeout) in the same step as the
   * first dish, so a table nobody ordered at stays free. Returns the saved order.
   */
  addDish(
    target: { orderId: string | null; tableId: string | null },
    input: DishInput,
    options?: { merge?: boolean },
  ): Promise<Order>;
  /** A line nobody sent: another quantity, options, note or seat. */
  replaceDish(orderId: string, lineId: string, input: DishInput): Promise<Order>;
  /** A line nobody sent, taken off the order. */
  removeDish(orderId: string, lineId: string): Promise<Order>;
  /**
   * A payment on one check, saved on the tablet and queued to push. It goes into this
   * tablet's open shift; with none open it is refused (`no_open_shift`).
   */
  pay(orderId: string, input: PaymentInput): Promise<Order>;
}

export type Who = Pick<PosContextValue, 'staffId' | 'deviceId' | 'folioPrefix'>;

let chain: Promise<unknown> = Promise.resolve();

/** One command at a time on the device, whatever fails before. */
function serially<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work, work);
  chain = run.catch(() => undefined);
  return run;
}

/**
 * The database an order may be written to. One that lives only in memory (a second tab, a
 * browser without OPFS) would lose the sale on reload and start the folio counter again, so
 * nothing is sold on it.
 */
async function writable(database: () => Promise<LocalDb>): Promise<LocalDb> {
  const db = await database();
  if (!db.persistent) {
    throw new PosError('not_saved', 'this window does not keep data after it closes');
  }
  return db;
}

async function readState<T>(db: LocalDb, key: string): Promise<T | null> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = ?`, [key]);
  return row === undefined ? null : (JSON.parse(String(row.value)) as T);
}

async function readDoc<T>(
  db: LocalDb,
  table: 'menu_item' | 'modifier_group' | 'floor_table',
  docId: string,
): Promise<T | null> {
  const [row] = await db.query(`SELECT doc FROM ${table} WHERE id = ?`, [docId]);
  return row === undefined ? null : (JSON.parse(String(row.doc)) as T);
}

async function lineInput(db: LocalDb, input: DishInput): Promise<Omit<LineInput, 'merge'>> {
  const item = await readDoc<MenuItem>(db, 'menu_item', input.menuItemId);
  if (item === null) {
    throw new PosError('not_found', `dish ${input.menuItemId} is not on this device`);
  }
  const groups: ModifierGroup[] = [];
  for (const groupId of item.modifier_group_ids ?? []) {
    const group = await readDoc<ModifierGroup>(db, 'modifier_group', groupId);
    if (group !== null) groups.push(group);
  }
  return {
    item,
    groups,
    ...(input.qty === undefined ? {} : { qty: input.qty }),
    ...(input.options === undefined ? {} : { options: input.options }),
    note: input.note ?? null,
    seat: input.seat ?? null,
  };
}

function saveOrder(order: Order, nowMs: number): SqlStatement[] {
  return [
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [order.id, order.status, order.table_id ?? null, JSON.stringify(order)],
    },
    {
      sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)
            ON CONFLICT (order_id) DO UPDATE SET rev = rev + 1, refused = NULL`,
      params: [order.id, nowMs],
    },
  ];
}

export function createOrderCommands(
  database: () => Promise<LocalDb>,
  who: Who,
  clock: () => number = Date.now,
): OrderCommands {
  /** A change to an order that exists. */
  function onOrder(
    orderId: string,
    apply: (order: Order, actor: Actor, db: LocalDb) => Promise<Order> | Order,
  ): Promise<Order> {
    return serially(async () => {
      const db = await writable(database);
      const before = await readOrder(db, orderId);
      if (before === null)
        throw new PosError('not_found', `order ${orderId} is not on this device`);
      const now = clock();
      const after = await apply(before, { by: who.staffId, deviceId: who.deviceId, now }, db);
      if (after === before) return before;
      await db.batch(saveOrder(after, now));
      notifyWrite();
      return after;
    });
  }

  return {
    addDish: (target, input, options) => {
      const merge = options?.merge === true;
      if (target.orderId !== null) {
        return onOrder(target.orderId, async (order, actor, db) =>
          addLine(order, { ...(await lineInput(db, input)), merge }, actor),
        );
      }
      return serially(async () => {
        const db = await writable(database);
        const now = clock();
        const actor: Actor = { by: who.staffId, deviceId: who.deviceId, now };
        // Taps that came together on a free table: the second finds the first one's order.
        const [open] =
          target.tableId === null
            ? []
            : await db.query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [
                target.tableId,
              ]);
        if (open !== undefined) {
          const before = await readOrder(db, String(open.id));
          if (before !== null) {
            const after = addLine(before, { ...(await lineInput(db, input)), merge }, actor);
            await db.batch(saveOrder(after, now));
            notifyWrite();
            return after;
          }
        }
        const location = await readState<Location>(db, 'location');
        if (location === null) {
          throw new PosError(
            'device_not_ready',
            'the device has no snapshot yet: nothing to sell from',
          );
        }
        const table =
          target.tableId === null ? null : await readDoc<Table>(db, 'floor_table', target.tableId);
        if (target.tableId !== null && table === null) {
          throw new PosError('not_found', `table ${target.tableId} is not on this device`);
        }
        const [counter] = await db.query(`SELECT value FROM folio_counter WHERE id = 1`);
        const next = Number(counter?.value ?? 0) + 1;
        const folio = `${who.folioPrefix}-${String(next).padStart(4, '0')}`;
        const empty = openOrder(
          { location, folio, table: table === null ? null : { id: table.id, label: table.label } },
          actor,
        );
        const order = addLine(empty, { ...(await lineInput(db, input)), merge }, actor);
        await db.batch([
          {
            sql: `INSERT INTO folio_counter (id, value) VALUES (1, ?)
                  ON CONFLICT (id) DO UPDATE SET value = excluded.value`,
            params: [next],
          },
          ...saveOrder(order, now),
        ]);
        notifyWrite();
        return order;
      });
    },

    replaceDish: (orderId, lineId, input) =>
      onOrder(orderId, async (order, actor, db) =>
        replaceLine(order, lineId, await lineInput(db, input), actor),
      ),

    removeDish: (orderId, lineId) =>
      onOrder(orderId, (order, actor) => removeLine(order, lineId, actor)),

    pay: (orderId, input) =>
      onOrder(orderId, async (order, actor, db) => {
        const shift = await readPaymentShift(db, who.deviceId);
        if (shift === null) {
          throw new PosError('no_open_shift', 'no cash shift is open on this location');
        }
        return addPayment(order, input, actor, shift.id);
      }),
  };
}

// Hooks ----------------------------------------------------------------------------------------

/** The commands for the person at the screen; null where there is no paired tablet. */
export function useOrderCommands(): OrderCommands | null {
  const context = usePosContext();
  return useMemo(
    () => (context === null ? null : createOrderCommands(localDb, context)),
    [context],
  );
}

/** Re-reads whenever a sync changed the local data or this device wrote an order. */
function useChanges(): string {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  return `${String(changes)}:${String(writes)}`;
}

export function useLocalCatalog(): { catalog: Catalog | null } {
  const { changes } = useSyncState();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readCatalog)
      .then(
        (next) => {
          if (!stopped) setCatalog(next);
        },
        () => {
          if (!stopped) setCatalog({ sections: [], groups: {} });
        },
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return { catalog };
}

export function useLocalOrder(orderId: string | null): { order: Order | null; loaded: boolean } {
  const changes = useChanges();
  const [state, setState] = useState<{ order: Order | null; loaded: boolean }>({
    order: null,
    loaded: orderId === null,
  });
  useEffect(() => {
    if (orderId === null) {
      setState({ order: null, loaded: true });
      return undefined;
    }
    let stopped = false;
    void localDb()
      .then((db) => readOrder(db, orderId))
      .then(
        (order) => {
          if (!stopped) setState({ order, loaded: true });
        },
        () => {
          if (!stopped) setState({ order: null, loaded: true });
        },
      );
    return () => {
      stopped = true;
    };
  }, [orderId, changes]);
  return state;
}
