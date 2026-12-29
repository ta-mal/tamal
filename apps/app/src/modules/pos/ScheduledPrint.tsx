import { useEffect, useRef, useState } from 'react';
import {
  dueClears,
  readAllergyOwed,
  removeAllergyOwed,
  staleClears,
} from '../../local/allergyClearOwed';
import { useDeviceOrderCommands } from '../../local/orderStore';
import { readOwed, removeOwed } from '../../local/pickupOwed';
import { dueToPrint, staleOwed } from '../../local/pickupView';
import { onServerClock } from '../../local/serverClock';
import { useSyncState } from '../../local/store';
import { useKitchenOrders } from '../../local/useKitchen';
import { S } from '../../strings';

const T = S.pos.orderScreen.pickup;
/** How often the tablet looks for a take-out whose time came. */
const TICK_MS = 20_000;

/**
 * #1649: prints the kitchen tickets of take-outs for later when their time comes (15 minutes
 * before the guest, or a "Mandar ya"), on the tablet that sent them. Each ticket comes out once:
 * its event leaves the tablet's owed list (`pickupOwed`) before the ticket is printed, so a
 * reload never prints it twice. A ticket that did not come out is told once, never retried in a
 * loop: Cocina still shows the dishes.
 *
 * Mounted by `DeviceApp` whenever the tablet is paired, logged in or locked (the idle lock and
 * every module change unmount the screens, never this), and prints through the device's own
 * commands: a ticket for dishes already sent needs no person.
 */
export function ScheduledPrint({ deviceId }: { deviceId: string }) {
  const { orders } = useKitchenOrders();
  const { hasSnapshot } = useSyncState();
  const commands = useDeviceOrderCommands(deviceId);
  const [now, setNow] = useState(() => Date.now());
  const [failed, setFailed] = useState<{ id: string; who: string }[]>([]);
  const inFlight = useRef(new Set<string>());
  /** Owed ids that looked stale, with the tick (`now`) they first did. */
  const staleBefore = useRef(new Map<string, number>());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (orders === null || commands === null) return;
    const owed = readOwed();
    // Never printable (cancelled, or not on this tablet any more): off the list, so it cannot grow
    // for ever. Only once the location's own data is loaded: an empty read before it is no proof.
    // An id is dropped only once it has looked stale for a whole tick: a send adds its id just
    // before its order is saved, and a look on older data may fall in between.
    const stale = hasSnapshot === true ? staleOwed(orders, owed) : [];
    const seen = new Map<string, number>();
    for (const eventId of stale) {
      const first = staleBefore.current.get(eventId) ?? now;
      if (now - first >= TICK_MS) removeOwed(eventId);
      else seen.set(eventId, first);
    }
    staleBefore.current = seen;
    const due = dueToPrint(orders, owed, deviceId, onServerClock(now));
    for (const { orderId, eventId } of due) {
      if (inFlight.current.has(eventId)) continue;
      inFlight.current.add(eventId);
      const order = orders.find((o) => o.id === orderId);
      const who = (order?.name ?? '').trim() || (order?.folio ?? '');
      const tell = () => {
        setFailed((before) => [...before, { id: eventId, who }]);
      };
      commands
        .printHeldKitchenForDevice(orderId, eventId)
        .then((outcome) => {
          if (outcome !== null && !outcome.ok) tell();
        }, tell)
        .finally(() => {
          // Off the owed list already: the next look does not find it again.
          inFlight.current.delete(eventId);
        });
    }
  }, [orders, commands, deviceId, hasSnapshot, now]);

  // TM-2089: the correction slips of a table allergy this tablet took off after a send print once
  // the server answered the clear (its order holds it counting); stale ones leave the list.
  const clearsInFlight = useRef(new Set<string>());
  const clearsStale = useRef(new Map<string, number>());
  useEffect(() => {
    if (orders === null || commands === null) return;
    const owed = readAllergyOwed();
    if (owed.size === 0) return;
    const stale = hasSnapshot === true ? staleClears(orders, owed) : [];
    const seen = new Map<string, number>();
    for (const eventId of stale) {
      const first = clearsStale.current.get(eventId) ?? now;
      if (now - first >= TICK_MS) removeAllergyOwed(eventId);
      else seen.set(eventId, first);
    }
    clearsStale.current = seen;
    for (const { orderId, eventId } of dueClears(orders, owed)) {
      if (clearsInFlight.current.has(eventId)) continue;
      clearsInFlight.current.add(eventId);
      commands
        .printAllergyClearForDevice(orderId, eventId)
        .catch(() => undefined)
        .finally(() => {
          clearsInFlight.current.delete(eventId);
        });
    }
  }, [orders, commands, hasSnapshot, now]);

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
