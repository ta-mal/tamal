import type { Order } from '@tamal/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import type { Floor } from '../../../local/queries';
import { foldSource, joinMode, planJoin } from '../../../local/tableJoin';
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
 * already sent, a payment) is not retried in a loop. Runs on the floor and on a bill (the other
 * tablet's bill usually arrives while a waiter is still adding dishes, before anything is sent).
 * `paused` holds it while a sheet or a payment is open on the bill; `onJoined` gets the bill that
 * stays, so the screen can follow its dishes.
 */
export function useAutoJoin(
  floor: Floor | null,
  {
    paused = false,
    only,
    onJoined,
    onNotice,
  }: {
    /** #1283: said to the waiter once the tablet joined `count` bills of a table by itself. */
    onNotice?: (tableId: string, count: number) => void;
    paused?: boolean;
    /** One table only (a bill's screen: its own); null: none; left out: every table. */
    only?: string | null | undefined;
    onJoined?: (stays: string) => void;
  } = {},
): void {
  const commands = useOrderCommands();
  const deviceId = usePosContext()?.deviceId ?? null;
  const tried = useRef(new Set<string>());
  const joined = useRef(onJoined);
  joined.current = onJoined;
  const noticed = useRef(onNotice);
  noticed.current = onNotice;
  useEffect(() => {
    if (commands === null || deviceId === null || floor === null || paused) return;
    // #1268: dishes this tablet folded onto a bill that another tablet had folded away go on to
    // the bill that one went into, and (#1447) a take-off of a dish it rang that raced a fold is
    // carried on. One query and a few reads (folded bills of the last two days with such a
    // take-off) when there is nothing to do.
    commands.rescueStrandedDishes().catch(() => undefined);
    for (const [tableId, orders] of doubledTables(floor)) {
      if (only !== undefined && only !== tableId) continue;
      const plan = planJoin(orders);
      if (!plan?.folded.some((order) => order.device_id === deviceId)) continue;
      const key = `${tableId}:${orders.map((order) => order.id).join(',')}`;
      if (tried.current.has(key)) continue;
      tried.current.add(key);
      // A failure leaves the bills as they were: the "Unir" band is still there.
      commands.joinTableBills(tableId, 'auto').then(
        (stays) => {
          if (stays === null) return;
          noticed.current?.(tableId, orders.length);
          joined.current?.(stays);
        },
        () => undefined,
      );
    }
  }, [floor, commands, deviceId, paused, only]);
}

/**
 * The "Unir" of the band: one tap folds this tablet's own bills that fold freely. Where the only
 * bills that fold freely are the other tablet's, the band has no button while that tablet has its
 * time to join them by itself (a dish would be copied twice if both did); once it has had it
 * (`OTHER_TABLET_WAIT_MS`, #1431) any tablet that holds both bills offers the button. Otherwise (a PIN is needed for dishes
 * already sent, a payment, a discount) it opens today's join sheet, starting from the newest
 * unpaid bill (`onSheet`). `onJoined` gets the bill that stays.
 */
export function useJoinBills(
  onSheet: (sourceId: string) => void,
  onJoined?: (survivorId: string) => void,
) {
  const commands = useOrderCommands();
  const deviceId = usePosContext()?.deviceId ?? null;
  // The table a tap is joining, and the table whose last tap failed: one band each, not all.
  const [busyTable, setBusy] = useState<string | null>(null);
  const [failedTable, setFailed] = useState<string | null>(null);
  const alive = useRef(true);
  // #1431: a band that waits for the other tablet gets its button once that tablet has had its
  // time (`OTHER_TABLET_WAIT_MS`), so the clock is read again every few seconds.
  const [, setTick] = useState(0);
  useEffect(() => {
    alive.current = true;
    const timer = setInterval(() => {
      setTick((tick) => tick + 1);
    }, 5_000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, []);
  const join = useCallback(
    (orders: readonly Order[]) => {
      const tableId = orders[0]?.table_id;
      if (commands === null || deviceId === null || tableId == null) return;
      const mode = joinMode(orders, deviceId, Date.now());
      if (mode === 'wait') return;
      if (mode === 'sheet') {
        const source = foldSource(orders);
        if (source !== undefined) onSheet(source.id);
        return;
      }
      setBusy(tableId);
      setFailed(null);
      commands.joinTableBills(tableId, 'tap').then(
        (stays) => {
          if (!alive.current) return;
          setBusy(null);
          if (stays !== null) onJoined?.(stays);
        },
        () => {
          if (!alive.current) return;
          setBusy(null);
          setFailed(tableId);
        },
      );
    },
    [commands, deviceId, onSheet, onJoined],
  );
  /** What the band of a table shows: the button (or not), busy, and the failure of its own tap. */
  const bandOf = (orders: readonly Order[]) => {
    const tableId = orders[0]?.table_id ?? null;
    return {
      canJoin: deviceId !== null && joinMode(orders, deviceId, Date.now()) !== 'wait',
      busy: tableId !== null && busyTable === tableId,
      failed: tableId !== null && failedTable === tableId,
    };
  };
  return { join, bandOf };
}
