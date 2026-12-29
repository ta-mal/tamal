import { useEffect, useState } from 'react';
import type { ApiClient, MenuItem } from '@tamal/api-client';
import { readStaffNames } from '../../admin/soldOutPeople';
import { soldOutLine, soldOutOnly } from '../../admin/soldOutView';
import { ALERTS_ES as T } from './alertsStrings';

interface Read {
  dishes: MenuItem[];
  names: ReadonlyMap<string, string>;
  zone: string;
}

/**
 * #1967 (proposed, recommended default "agotados", waiter loop r88): "Agotados ahora" in Alertas,
 * the dishes that are out with who marked them and when. It is information, not an alert to mark
 * as seen: a dish that is back leaves the list by itself. An account that may not read the menu
 * sees no section, and a failed read shows nothing rather than a false "nada está agotado".
 */
export function SoldOutAlerts({ api, place }: { api: ApiClient; place: string }) {
  const [read, setRead] = useState<Read | null>(null);
  useEffect(() => {
    const run = { stopped: false };
    void (async () => {
      try {
        const [dishes, names, locations] = await Promise.all([
          api.listAll('listMenuItems', place === '' ? {} : { query: { location_id: place } }),
          readStaffNames(api),
          api.listAll('listLocations').catch(() => []),
        ]);
        if (run.stopped) return;
        const zone = locations.find((l) => l.id === place)?.timezone ?? locations[0]?.timezone;
        setRead({ dishes: soldOutOnly(dishes), names, zone: zone ?? 'America/Mexico_City' });
      } catch {
        if (!run.stopped) setRead(null);
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, place]);

  if (read === null) return null;
  return (
    <section className="alert-out" aria-label={T.agotadosAhora} data-testid="alert-out">
      <h2 className="alert-out-title">{T.agotadosAhora}</h2>
      {read.dishes.length === 0 ? (
        <p>{T.agotadosNinguno}</p>
      ) : (
        <ul>
          {read.dishes.map((d) => (
            <li key={d.id} className="alert-out-row">
              <b>{d.name}</b>
              <small>{soldOutLine(d, read.names, read.zone, Date.now())}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
