import { useEffect, useRef } from 'react';
import { dropHeldServe, leftByClosedPages } from '../../local/heldServes';
import { useDeviceOrderCommands } from '../../local/orderStore';
import { useSyncState } from '../../local/store';

/**
 * #1762: saves the "Lista para servir" taps a closed page left (the tablet closed, reloaded or
 * died within their 5 s "Deshacer"), once, when the tablet opens again: each in its tapper's name
 * and at its tap's time, through the device's own commands, so it needs nobody logged in. Each
 * record goes once its save settled, saved or not (a tap whose order is gone or whose tapper may
 * no longer sell is not tried again at every start). A tap saved after all adds nothing: its event
 * id was made at the tap.
 *
 * Mounted by `DeviceApp` whenever the tablet is paired, like `ScheduledPrint`. Only taps of
 * another page load: the floor of this one saves its own.
 */
export function HeldServes({ deviceId }: { deviceId: string }) {
  const commands = useDeviceOrderCommands(deviceId);
  const { hasSnapshot } = useSyncState();
  const done = useRef(false);

  useEffect(() => {
    // The location's data first: an order read before it loads is no proof it is gone.
    if (commands === null || hasSnapshot !== true || done.current) return;
    done.current = true;
    for (const mark of leftByClosedPages()) {
      void Promise.allSettled(
        mark.targets.map((target) =>
          commands.saveHeldServedForDevice({ ...target, by: mark.by, tappedAt: mark.tappedAt }),
        ),
      ).then(() => {
        dropHeldServe(mark.id);
      });
    }
  }, [commands, hasSnapshot]);

  return null;
}
