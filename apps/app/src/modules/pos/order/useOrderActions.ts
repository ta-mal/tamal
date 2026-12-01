import type { DecimalString, Order, OrderLine } from '@tamal/api-client';
import { useEffect, useMemo, useRef } from 'react';
import { useServices } from '../../../app/services';
import { q } from '../../../local/index';
import { localQuery, usePos } from '../../../local/react';
import { es } from '../../../strings';
import { POS_CHOICES } from '../config';
import { useSayError } from '../hooks';
import { factsOf, qtyOf, type TicketRow, unsentRows, wholeQty } from './lines';

/** What a person chose for a line: the dish, its options, a note, a seat and how many. */
export interface LineDraft {
  menuItemId: string;
  options: readonly { optionId: string; qty?: number }[];
  note: string | null;
  seat: number | null;
  qty: DecimalString;
}

export interface OrderActions {
  /** Adds a dish to the order. Resolves with the row it ended up in, or null when refused. */
  add: (draft: LineDraft) => Promise<TicketRow | null>;
  /** One more or one less of a row that was not sent. Never below one: that is `remove`. */
  step: (rowKey: string, by: 1 | -1) => void;
  /** Changes what a row is: its options, note, seat or quantity. False when refused. */
  change: (rowKey: string, draft: LineDraft) => Promise<boolean>;
  /** Takes a row that was not sent off the order, and offers to put it back. */
  remove: (rowKey: string) => void;
  /** One more of a line the kitchen already has, as a new line not sent yet. */
  repeat: (line: OrderLine) => void;
  /** Resolves once every tap made so far has been saved or refused. */
  settled: () => Promise<unknown>;
}

/**
 * How far along a document is: lines are only ever added, and a void and a sending are set
 * once, so the count of the three never goes down. Of two copies of one order, the one that
 * is further along is the newer one.
 */
function progress(order: Order): number {
  const lines = order.lines ?? [];
  return (
    lines.length * 1_000_000 +
    lines.filter((line) => line.void != null).length * 1000 +
    lines.filter((line) => line.sent_at != null).length
  );
}

const newer = (a: Order, b: Order): Order => (a.id !== b.id || progress(b) >= progress(a) ? b : a);

/**
 * Everything the order screen does to the lines of an order, through `usePos()`.
 *
 * Taps are kept in the order they were made: each one waits for the one before and then looks
 * at the order as that one left it. So five fast taps on "+" are five, although a line is a
 * new line (with a new id) after each of them, and the screen had no time to draw them. A row
 * is found by its key, which stays the same while the row changes (`lines.ts`).
 *
 * The order a command returns is shown at once, without waiting for the database to be read
 * again: it is the document that was just saved.
 */
export function useOrderActions(order: Order): OrderActions {
  const pos = usePos();
  const { toasts, local, queryClient } = useServices();
  const sayError = useSayError();
  const latest = useRef(order);
  const tail = useRef<Promise<unknown>>(Promise.resolve());
  const orderId = order.id;

  useEffect(() => {
    latest.current = newer(latest.current, order);
  }, [order]);

  // "Deshacer" belongs to the screen that offered it: it leaves with it.
  const undoToast = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (undoToast.current !== null) toasts.dismiss(undoToast.current);
    },
    [toasts],
  );

  return useMemo(() => {
    const merge = POS_CHOICES.unsentLines === 'grouped';

    /** After the taps before it: `work` sees the order as they left it. A refusal is said. */
    function inTurn<T>(work: (fresh: Order) => Promise<T> | T, refused: T): Promise<T> {
      const result = tail.current
        .then(() => work(latest.current))
        .catch((error: unknown) => {
          sayError(error);
          return refused;
        });
      tail.current = result;
      return result;
    }

    /** What a command saved: the newest copy there is, on the screen now. */
    function saved(after: Order): Order {
      latest.current = newer(latest.current, after);
      queryClient.setQueryData(localQuery(local, q.order(orderId)).queryKey, latest.current);
      return after;
    }

    const rowOf = (fresh: Order, rowKey: string) =>
      unsentRows(fresh).find((row) => row.key === rowKey);

    /**
     * An order someone already paid towards takes nothing more: the amounts were agreed.
     * Asked of the order as it is now, so it also holds for a payment taken on another device.
     */
    const paidTowards = (fresh: Order): boolean => {
      if (fresh.totals.paid <= 0) return false;
      toasts.show({ text: es.pos.ticket.locked });
      return true;
    };

    const add = (draft: LineDraft) =>
      inTurn(async (fresh) => {
        if (paidTowards(fresh)) return null;
        const known = new Set((fresh.lines ?? []).map((line) => line.id));
        const after = saved(await pos.addLine(orderId, { ...draft, merge }));
        // The line this tap made: new, and of this dish (a pull may have brought another
        // device's new line in the same moment).
        const fresher = unsentRows(after).filter((row) => !known.has(row.line.id));
        return fresher.reverse().find((row) => row.line.menu_item_id === draft.menuItemId) ?? null;
      }, null);

    return {
      add,
      settled: () => tail.current,

      step: (rowKey, by) => {
        void inTurn(async (fresh) => {
          const row = rowOf(fresh, rowKey);
          const now = row === undefined ? null : wholeQty(row.line.qty);
          if (row === undefined || now === null || now + by < 1) return;
          if (by > 0 && paidTowards(fresh)) return;
          saved(
            await pos.replaceLine(orderId, row.line.id, {
              ...factsOf(row.line),
              qty: qtyOf(now + by),
            }),
          );
        }, undefined);
      },

      change: (rowKey, draft) =>
        inTurn(async (fresh) => {
          const row = rowOf(fresh, rowKey);
          if (row === undefined) {
            // It was sent or taken off (on another device) while its sheet was open.
            toasts.show({ text: es.pos.errors.line_voided, tone: 'error' });
            return false;
          }
          if (paidTowards(fresh)) return false;
          saved(
            await pos.replaceLine(orderId, row.line.id, {
              ...draft,
              checkId: row.line.check_id,
              merge,
            }),
          );
          return true;
        }, false),

      remove: (rowKey) => {
        void inTurn(async (fresh) => {
          const row = rowOf(fresh, rowKey);
          if (row === undefined) return;
          const { line } = row;
          saved(await pos.removeLine(orderId, line.id));
          undoToast.current = toasts.show({
            text: es.pos.ticket.removed(line.name),
            action: {
              label: es.pos.ticket.undo,
              run: () => {
                void add({ ...factsOf(line), qty: line.qty });
              },
            },
          });
        }, undefined);
      },

      repeat: (line) => {
        void inTurn(async (fresh) => {
          if (paidTowards(fresh)) return;
          saved(await pos.addLine(orderId, { ...factsOf(line), qty: qtyOf(1), merge }));
          toasts.show({ text: es.pos.ticket.repeated(line.name) });
        }, undefined);
      },
    };
  }, [pos, toasts, local, queryClient, sayError, orderId]);
}
