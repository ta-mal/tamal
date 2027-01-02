import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type Alert, isApiError } from '@tamal/api-client';
import { useShowBranch } from '../../../shell/branch';
import { counted, onePendingMore, setPendingAlerts } from '../../../shell/pendingAlerts';
import { Icon, type IconName } from '../../../ui/Icon';
import { LocationPicker, useServerData } from '../../admin/kit';
import '../../pos/floor.css';
import '../inventory/inventory.css';
import { type Asked, askInventory } from '../inventory/ask';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import { FormSheet, type InventoryAccess, Loading, sayWithUndo } from '../inventory/kit';
import { alertsAt, opens, pendingIn, tell } from './alerts';
import './alerts.css';
import { ALERTS_ES as T } from './alertsStrings';
import { DeviceClockAlerts } from './DeviceClockAlerts';
import { RecountAloneAlerts } from './RecountAloneAlerts';
import { SoldOutAlerts } from './SoldOutAlerts';
import { DoubleChargeAlerts } from '../../pos/DoubleChargeList';

const ICONS: Record<Alert['kind'], IconName> = {
  low_stock: 'boxOpen',
  price_increase: 'rise',
  inventory_variance: 'count',
  margin_breach: 'percent',
  cash_difference: 'cash',
};

/** The list on screen, if there is one: Deshacer may be pressed after leaving it, or after coming back. */
let onScreen: ((row: Alert) => void) | null = null;

function Kind({ alert }: { alert: Alert }) {
  return (
    <span className="alert-kind">
      <Icon name={ICONS[alert.kind]} />
      {T.tipo[alert.kind]}
    </span>
  );
}

/** Alertas (#212): what ran low, rose, was missing or leaves too little, one row per problem. */
export function AlertsHome({
  access,
  canMark,
  onInventory,
}: {
  access: InventoryAccess;
  /** Marking one as seen needs an account that is not support's: they only read. */
  canMark: boolean;
  /** Goes to Inventario, where the navigation has it. */
  onInventory: (() => void) | undefined;
}) {
  const { api, locations, onExpired } = access;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  useShowBranch(locations.find((l) => l.id === place)?.name);
  const [open, setOpen] = useState<string | null>(null);
  /** The ones being marked: a second tap on the same one does nothing, another one goes. */
  const busy = useRef(new Set<string>());
  const list = useRef<HTMLDivElement>(null);
  /** The row that was marked: its place in the list takes the keyboard. */
  const marked = useRef<number | null>(null);
  const { data, failed, reload, change } = useServerData<Alert[]>(
    async () => {
      await counted();
      return api.listAll('listAlerts', { query: { limit: 200 } });
    },
    'alerts',
    onExpired,
    T.noCargo,
  );
  useEffect(() => {
    if (data !== null && canMark) setPendingAlerts(pendingIn(data));
  }, [data, canMark]);
  useEffect(() => {
    if (marked.current === null) return;
    const buttons = list.current?.querySelectorAll<HTMLElement>('.alert-see') ?? [];
    (buttons[Math.min(marked.current, buttons.length - 1)] ?? list.current)?.focus();
    marked.current = null;
  }, [data]);

  const here = data === null ? [] : alertsAt(data, place);
  const waiting = here.filter((a) => a.status === 'open');
  const seen = here.filter((a) => a.status === 'acknowledged');
  const shown = here.find((a) => a.id === open);
  const put = useCallback(
    (row: Alert) => {
      change((rows) => rows.map((a) => (a.id === row.id ? row : a)));
    },
    [change],
  );
  useEffect(() => {
    onScreen = put;
    return () => {
      onScreen = null;
    };
  }, [put]);
  const see = async (alert: Alert) => {
    if (busy.current.has(alert.id)) return;
    busy.current.add(alert.id);
    const path = { id: alert.id };
    try {
      const row = await api.call('acknowledgeAlert', {
        path,
        body: { level: alert.level ?? null },
      });
      put(row);
      if (row.status === 'open') {
        toast.warning(T.empeoro); // the row, or its panel, now says how
        return;
      }
      marked.current = waiting.indexOf(alert);
      setOpen((id) => (id === alert.id ? null : id));
      sayWithUndo(
        T.visto,
        T.noVisto,
        async () => {
          const back = await api.call('reopenAlert', { path });
          if (onScreen !== null) onScreen(back);
          else if (back.status === 'open') onePendingMore();
        },
        reload,
      );
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else {
        toast.error(
          isApiError(error) && !error.unreachable ? error.messageEs : INVENTORY_ES.errores.guardar,
        );
      }
    } finally {
      busy.current.delete(alert.id);
    }
  };
  const go = (what: Asked) => {
    askInventory(what);
    onInventory?.();
  };
  // the sections of Inventario as `registry.ts` opens them, and no ingredient to a PIN session
  const canGo = (alert: Alert) =>
    alert.kind !== 'cash_difference' && // #1998: a drawer's difference has nothing to open
    onInventory !== undefined &&
    {
      stock: access.canWrite || access.canSeeCosts,
      recipes: access.canWrite && access.canSeeCosts, // a recipe opens to be edited
      counts: access.canWrite,
    }[opens(alert, place).tab];

  return (
    <div className="inventory alerts">
      <header className="inv-top">
        {/* the module's own heading says it to a screen reader */}
        <p className="alerts-title" aria-hidden="true">
          {T.titulo}
        </p>
        <p className="alerts-left" role="status">
          {waiting.length > 0 && T.pendientes(waiting.length)}
        </p>
      </header>
      {locations.length > 1 && (
        <div className="inv-tools">
          <LocationPicker
            locations={locations.map((l) => {
              const n = data === null ? 0 : pendingIn(alertsAt(data, l.id));
              return n === 0 ? l : { ...l, name: `${l.name} (${n})` };
            })}
            value={place}
            disabled={false}
            onChange={setPlace}
          />
        </div>
      )}
      {(data === null || failed !== null) && <Loading failed={failed} reload={reload} />}
      {data !== null && (
        <div className="inv-list" ref={list} tabIndex={-1}>
          {waiting.length > 0 ? (
            <ul aria-label={T.lista}>
              {waiting.map((a) => {
                const { title, lead, more } = tell(a);
                return (
                  <li key={a.id} className="alert-row">
                    <button
                      type="button"
                      className="inv-row alert-open"
                      onClick={() => {
                        setOpen(a.id);
                      }}
                    >
                      <Kind alert={a} />
                      <b>{title}</b>
                      <span>
                        {lead} {more}
                      </span>
                    </button>
                    {canMark && (
                      <button
                        type="button"
                        className="btn btn-outline alert-see"
                        aria-label={T.verVista(title)}
                        onClick={() => void see(a)}
                      >
                        <Icon name="check" />
                        <span>{T.vista}</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="inv-calm">
              <Icon name="allGood" />
              <h2>{T.vacio}</h2>
              <p>{T.vacioTexto}</p>
            </div>
          )}
          {seen.length > 0 && (
            <details className="inv-more">
              <summary>{T.vistas(seen.length)}</summary>
              <p>{T.vistasAyuda}</p>
              <ul aria-label={T.vistas(seen.length)}>
                {seen.map((a) => (
                  <li key={a.id}>
                    <button
                      type="button"
                      className="inv-row alert-open"
                      onClick={() => {
                        setOpen(a.id);
                      }}
                    >
                      <b>{tell(a).title}</b>
                      <small>{T.tipo[a.kind]}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <DeviceClockAlerts api={api} place={place} />
          <SoldOutAlerts api={api} place={place} />
          {/* TM-2264: cortes recounted with the manager's own PIN, no second manager there */}
          <RecountAloneAlerts api={api} place={place} />
          {/* TM-2151: checks charged twice, from the bills this tablet holds */}
          <DoubleChargeAlerts />
        </div>
      )}
      {shown !== undefined && (
        <Detail
          alert={shown}
          onClose={() => {
            setOpen(null);
          }}
          onSee={canMark && shown.status === 'open' ? () => void see(shown) : undefined}
          onGo={
            canGo(shown)
              ? () => {
                  go(opens(shown, place));
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

function Detail({
  alert,
  onClose,
  onSee,
  onGo,
}: {
  alert: Alert;
  onClose: () => void;
  onSee: (() => void) | undefined;
  onGo: (() => void) | undefined;
}) {
  const { title, lead, more, list } = tell(alert);
  return (
    <FormSheet
      title={title}
      onClose={onClose}
      {...(onGo &&
        alert.kind !== 'cash_difference' && { main: T.abrir[alert.kind], onSubmit: onGo })}
      {...(onSee && {
        second: (
          <button type="button" className="btn btn-outline" onClick={onSee}>
            {T.vista}
          </button>
        ),
      })}
    >
      <Kind alert={alert} />
      <p className="alert-lead">{lead}</p>
      {list === null && more !== '' && <p>{more}</p>}
      {list !== null && (
        <section>
          <h3>{list.title}</h3>
          <ul className="alert-list">
            {list.rows.map((r) => (
              <li key={r.id}>
                <span>{r.name}</span>
                {r.money !== null && <span className="mono inv-lost">{r.money}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </FormSheet>
  );
}
