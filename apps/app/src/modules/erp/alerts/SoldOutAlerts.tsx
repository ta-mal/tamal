import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { refusals } from '../../../local/availability';
import type { ApiClient, MenuItem } from '@tamal/api-client';
import {
  soldOutDishes,
  soldOutMeta,
  useMarkMenu,
  useSoldOutPlace,
} from '../../../local/kitchenMarks';
import { markDishes, untilOf } from '../../../local/markDishes';
import { onServerClock } from '../../../local/serverClock';
import { S } from '../../../strings';
import { readStaffNames } from '../../admin/soldOutPeople';
import { soldOutOnly } from '../../admin/soldOutView';
import { KS } from '../../pos/kitchen/soldOutStrings';
import { usePosContext } from '../../pos/PosContext';
import { maySoldOut, soldOutRowMeta } from './agotarFromAlert';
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
 *
 * TM-2289 (proposed, recommended default "agotar-desde-alerta", blind loop r158): each row says it
 * as Cocina's Agotados list does ("Marisol · 22:21 · por hoy"), and on a PIN tablet it is that
 * list: read from the tablet's own menu, with "Hay de nuevo" for whoever holds `pos.sold_out`.
 * The manager's browser holds no local database: it reads the server and has no button.
 */
export function SoldOutAlerts({ api, place }: { api: ApiClient; place: string }) {
  return usePosContext() === null ? <FromServer api={api} place={place} /> : <FromTablet />;
}

function Section({ children }: { children: ReactNode }) {
  return (
    <section className="alert-out" aria-label={T.agotadosAhora} data-testid="alert-out">
      <h2 className="alert-out-title">{T.agotadosAhora}</h2>
      {children}
    </section>
  );
}

function FromServer({ api, place }: { api: ApiClient; place: string }) {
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
    <Section>
      {read.dishes.length === 0 ? (
        <p>{T.agotadosNinguno}</p>
      ) : (
        <ul>
          {read.dishes.map((d) => (
            <li key={d.id} className="alert-out-row">
              <b>{d.name}</b>
              <small data-testid="alert-out-meta">
                {soldOutRowMeta(d, read.names, read.zone, Date.now())}
              </small>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function FromTablet() {
  const pos = usePosContext();
  const menu = useMarkMenu();
  const where = useSoldOutPlace();
  const [problem, setProblem] = useState<string | null>(null);
  // the server's own refusal of a mark (the PIN may not mark, or ended), as Cocina says it
  const refusal = useSyncExternalStore(refusals.subscribe, refusals.get);
  // nothing read yet, or no menu on this tablet: say nothing rather than a false "nada está agotado"
  if (menu === null || menu.length === 0 || where === null) return null;
  const out = soldOutDishes(menu);
  const session = pos?.pinSession;
  const back = pos !== null && session !== undefined && maySoldOut(pos) ? { pos, session } : null;
  return (
    <Section>
      {(problem ?? refusal) !== null && (
        <p className="notice notice-error" role="alert" data-testid="alert-out-problem">
          {problem ?? refusal}
        </p>
      )}
      {out.length === 0 ? (
        <p>{T.agotadosNinguno}</p>
      ) : (
        <ul>
          {out.map((item) => (
            <li key={item.id} className="alert-out-row alert-out-back-row">
              <b>{item.name}</b>
              <small data-testid="alert-out-meta">
                {soldOutMeta(item, where, onServerClock(Date.now()), {
                  day: KS.metaDay,
                  kept: KS.metaKept,
                  join: KS.meta,
                })}
              </small>
              {back !== null && (
                <button
                  type="button"
                  className="btn btn-outline alert-out-back"
                  aria-label={KS.backFor(item.name)}
                  onClick={() => {
                    setProblem(null);
                    void markDishes(back.pos, back.session, [item], true, untilOf(item)).then(
                      ({ failed }) => {
                        // the row leaves the list by itself when it is back on sale
                        if (failed) setProblem(S.pos.menu.mark.failed);
                      },
                    );
                  }}
                >
                  {KS.back}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
