import { useEffect, useRef, useState } from 'react';
import { type HeldServe, type HeldTarget, saveLeftTaps } from '../../local/heldServes';
import { useDeviceOrderCommands } from '../../local/orderStore';
import { stampNow } from '../../local/serverClock';
import { localDb, useSyncState } from '../../local/store';

/** The longest wait before the taps are looked at again. */
const MAX_WAIT_MS = 60_000;

/**
 * #1762: saves the "Lista para servir" taps a closed page left (the tablet closed, reloaded or
 * died within their 5 s "Deshacer") when the tablet opens again: each in its tapper's name and at
 * its tap's time, through the device's own commands, so it needs nobody logged in. A tap is taken
 * only once it is past `LEFT_AFTER_MS`, so a second tab still open keeps its own "Deshacer"; a
 * younger one is looked at again when it is due. Each record goes once its save settled, saved or
 * not (a tap whose order is gone or whose tapper may no longer sell is not tried at every start).
 * A tap saved after all adds nothing: its event id was made at the tap.
 *
 * Mounted by `DeviceApp` whenever the tablet is paired, like `ScheduledPrint`. Only taps of
 * another page load: the floor of this one saves its own.
 */
// TODO: #1801 hide the chip of lines a closed page's tap names until it is saved (up to 8 s).
export function HeldServes({ deviceId }: { deviceId: string }) {
  const commands = useDeviceOrderCommands(deviceId);
  const { hasSnapshot } = useSyncState();
  const inFlight = useRef(new Set<string>());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    // The location's data first: an order read before it loads is no proof it is gone.
    if (commands === null || hasSnapshot !== true) return;
    let timer: number | undefined;
    let gone = false;
    const save = (mark: HeldServe, target: HeldTarget) =>
      commands.saveHeldServedForDevice({ ...target, by: mark.by, tappedAt: mark.tappedAt });
    // TM-2153: the taps were dated on the stamping clock, so their "due" is read on it too
    void saveLeftTaps(localDb, deviceId, stampNow(), save, inFlight.current).then(
      ({ next }) => {
        if (next === null || gone) return;
        timer = window.setTimeout(
          () => {
            setTick((n) => n + 1);
          },
          // `next` is at most a minute and 8 s away (`leftByClosedPages`); capped all the same.
          Math.min(Math.max(0, next - stampNow()), MAX_WAIT_MS),
        );
      },
      () => undefined, // the database would not open: the next start looks again
    );
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [commands, deviceId, hasSnapshot, tick]);

  return null;
}
