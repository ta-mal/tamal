import { useEffect, useRef, useState } from 'react';
import { useOrderCommands } from '../../local/orderStore';
import { readOwed } from '../../local/pickupOwed';
import { dueToPrint } from '../../local/pickupView';
import { onServerClock } from '../../local/serverClock';
import { useKitchenOrders } from '../../local/useKitchen';
import { S } from '../../strings';
import { usePosContext } from './PosContext';

const T = S.pos.orderScreen.pickup;
/** How often the tablet looks for a take-out whose time came. */
const TICK_MS = 20_000;

/**
 * #1649: prints the kitchen tickets of take-outs for later when their time comes (15 minutes
 * before the guest, or a "Mandar ya"), on the tablet that sent them. Each ticket comes out once:
 * its event leaves the tablet's owed list (`pickupOwed`) before the ticket is printed, so a
 * reload never prints it twice. A ticket that did not come out is told once, never retried in a
 * loop: Cocina still shows the dishes.
 */
export function ScheduledPrint() {
  const { orders } = useKitchenOrders();
  const commands = useOrderCommands();
  const deviceId = usePosContext()?.deviceId ?? null;
  const [now, setNow] = useState(() => Date.now());
  const [failed, setFailed] = useState<{ id: string; who: string }[]>([]);
  const inFlight = useRef(new Set<string>());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (orders === null || commands === null || deviceId === null) return;
    const due = dueToPrint(orders, readOwed(), deviceId, onServerClock(now));
    for (const { orderId, eventId } of due) {
      if (inFlight.current.has(eventId)) continue;
      inFlight.current.add(eventId);
      const order = orders.find((o) => o.id === orderId);
      const who = (order?.name ?? '').trim() || (order?.folio ?? '');
      const tell = () => {
        setFailed((before) => [...before, { id: eventId, who }]);
      };
      commands
        .printHeldKitchen(orderId, eventId)
        .then((outcome) => {
          if (outcome !== null && !outcome.ok) tell();
        }, tell)
        .finally(() => {
          // Off the owed list already: the next look does not find it again.
          inFlight.current.delete(eventId);
        });
    }
  }, [orders, commands, deviceId, now]);

  if (failed.length === 0) return null;
  return (
    <div className="pos-toasts" role="alert" data-testid="scheduled-print-failed">
      {failed.map((each) => (
        <p key={each.id} className="pos-toast">
          {T.printFailed(each.who)}
          <button
            type="button"
            className="pos-toast-action"
            onClick={() => {
              setFailed((before) => before.filter((f) => f.id !== each.id));
            }}
          >
            {T.understood}
          </button>
        </p>
      ))}
    </div>
  );
}
