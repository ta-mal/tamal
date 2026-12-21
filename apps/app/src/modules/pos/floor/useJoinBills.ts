import type { Order } from '@tamal/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import type { Floor } from '../../../local/queries';
import { foldSource, joinsInOneTap, planJoin } from '../../../local/tableJoin';
import { usePosContext } from '../PosContext';

/** The tables with more than one open bill, by table id. */
export function doubledTables(floor: Floor): Map<string, Order[]> {
  const found = new Map<string, Order[]>();
  for (const area of floor.areas) {
    for (const each of area.tables) {
      if (each.orders.length > 1) found.set(each.table.id, each.orders);
    }
  }
  return found;
}

/**
 * #1259: the tablet joins by itself the bills it made that fold with nobody's PIN (`planJoin`).
 * It tries again only when the bills of a table change, so a pair that stays apart (dishes
 * already sent, a payment) is not retried in a loop. Runs where the floor is shown.
 */
export function useAutoJoin(floor: Floor): void {
  const commands = useOrderCommands();
  const deviceId = usePosContext()?.deviceId ?? null;
  const tried = useRef(new Set<string>());
  useEffect(() => {
    if (commands === null || deviceId === null) return;
    for (const [tableId, orders] of doubledTables(floor)) {
      const plan = planJoin(orders);
      if (!plan?.folded.some((order) => order.device_id === deviceId)) continue;
      const key = `${tableId}:${orders.map((order) => order.id).join(',')}`;
      if (tried.current.has(key)) continue;
      tried.current.add(key);
      // A failure leaves the bills as they were: the "Unir" band is still there.
      commands.joinTableBills(tableId, 'auto').catch(() => undefined);
    }
  }, [floor, commands, deviceId]);
}

/**
 * The "Unir" of the band: one tap folds this tablet's own bills that fold freely; where there is
 * none (the other tablet made the bill, a PIN is needed for dishes already sent, a payment or a
 * discount), it opens today's join sheet instead, starting from the newest unpaid bill
 * (`onSheet`). `onJoined` gets the bill that stays.
 */
export function useJoinBills(
  onSheet: (sourceId: string) => void,
  onJoined?: (survivorId: string) => void,
) {
  const commands = useOrderCommands();
  const deviceId = usePosContext()?.deviceId ?? null;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const join = useCallback(
    (orders: readonly Order[]) => {
      const tableId = orders[0]?.table_id;
      if (commands === null || deviceId === null || tableId == null) return;
      if (!joinsInOneTap(orders, deviceId)) {
        const source = foldSource(orders);
        if (source !== undefined) onSheet(source.id);
        return;
      }
      setBusy(true);
      setFailed(false);
      commands.joinTableBills(tableId, 'tap').then(
        (stays) => {
          if (!alive.current) return;
          setBusy(false);
          if (stays !== null) onJoined?.(stays);
        },
        () => {
          if (!alive.current) return;
          setBusy(false);
          setFailed(true);
        },
      );
    },
    [commands, deviceId, onSheet, onJoined],
  );
  return { join, busy, failed };
}
