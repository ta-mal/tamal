import { useEffect, useState } from 'react';
import type { ApiClient, DeviceClock } from '@tamal/api-client';
import { clockGapWords } from '../../../pin/clockNote';
import { readStaffNames } from '../../admin/soldOutPeople';
import { ALERTS_ES as T } from './alertsStrings';

/**
 * TM-2153 (proposed, recommended default): "La tablet de Ana tiene la hora mal (27 h adelantada)".
 * `ahead_ms` is the device's clock less the server's (positive: ahead); the shared words read the
 * server's less the device's, hence the sign.
 */
export function deviceClockLine(clock: DeviceClock, names: ReadonlyMap<string, string>): string {
  const { way, amount } = clockGapWords(0 - clock.ahead_ms);
  // the server's name first: a manager on a PIN session may not list the staff
  const who = clock.staff_name ?? (clock.staff_id === null ? undefined : names.get(clock.staff_id));
  return who === undefined
    ? T.horaMalTablet(clock.device_name, way, amount)
    : T.horaMalDe(who, way, amount);
}

/**
 * Information in Alertas, not an alert to mark as seen: the tablets whose clock was off at their
 * latest push. No rows, or a failed read: nothing shown.
 */
export function DeviceClockAlerts({ api, place }: { api: ApiClient; place: string }) {
  const [read, setRead] = useState<{
    clocks: DeviceClock[];
    names: ReadonlyMap<string, string>;
  } | null>(null);
  useEffect(() => {
    const run = { stopped: false };
    void (async () => {
      if (place === '') return;
      try {
        const [clocks, names] = await Promise.all([
          api.call('listDeviceClocks', { path: { id: place } }),
          readStaffNames(api),
        ]);
        if (!run.stopped) setRead({ clocks, names });
      } catch {
        if (!run.stopped) setRead(null);
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, place]);

  return read === null ? null : <DeviceClockRows clocks={read.clocks} names={read.names} />;
}

/** The rows; nothing at all when no tablet has its hour wrong. */
export function DeviceClockRows({
  clocks,
  names,
}: {
  clocks: readonly DeviceClock[];
  names: ReadonlyMap<string, string>;
}) {
  if (clocks.length === 0) return null;
  return (
    <section className="alert-out" aria-label={T.horaMalTitulo} data-testid="alert-clocks">
      <ul>
        {clocks.map((c) => (
          <li key={c.device_id} className="alert-out-row">
            <b>{deviceClockLine(c, names)}</b>
            <small>{T.horaMalAyuda}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
