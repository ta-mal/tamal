import { useEffect, useState, useSyncExternalStore } from 'react';
import { localDb, useSyncState } from './store';
import { localWrites } from './writes';

/**
 * TM-2089: true while this tablet holds changes of the order the server has not answered yet (the
 * order sits in `order_pending`). A clear after Enviar is "waiting for the server" only then.
 * Read again after every write, pull and push.
 */
// TODO: #2120 wait for the server's copy (not just the push confirm), start as waiting, skip refused.
export function useOrderWaiting(orderId: string): boolean {
  const { changes, outbox } = useSyncState();
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount);
  const [waiting, setWaiting] = useState(false);
  const outboxKey = JSON.stringify(outbox);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => db.query(`SELECT 1 AS n FROM order_pending WHERE order_id = ?`, [orderId]))
      .then(
        (rows) => {
          if (!stopped) setWaiting(rows.length > 0);
        },
        () => {
          if (!stopped) setWaiting(false);
        },
      );
    return () => {
      stopped = true;
    };
  }, [orderId, changes, writes, outboxKey]);
  return waiting;
}
