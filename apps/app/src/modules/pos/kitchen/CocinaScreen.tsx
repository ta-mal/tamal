import { hasPermission } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fireClock, heldOrders, pickupClock } from '../../../local/pickupView';
import { onServerClock } from '../../../local/serverClock';
import { clockOf } from '../order/clock';
import {
  KITCHEN_SLOW_MIN,
  kitchenTickets,
  minutesSince,
  type KitchenTicketView,
} from '../../../local/kitchenDocs';
import { readyTickets, type ReadyTicketView } from '../../../local/kitchenListas';
import { useOrderCommands, useVoidInfo } from '../../../local/orderStore';
import { useStations } from '../../../local/useStations';
import { useKitchenOrders } from '../../../local/useKitchen';
import { orderTitle } from '../orders';
import { usePosContext } from '../PosContext';
import { K } from './kitchenStrings';
import { KitchenSoldOut } from './KitchenSoldOut';
import { ListasPanel } from './ListasPanel';
import { VouchSheet } from './VouchSheet';
import './kitchen.css';

/** #1580: the kitchen event a manager is confirming with their PIN. */
interface Vouching {
  orderId: string;
  eventId: string;
  what: string;
  who: string;
}

const STATION_KEY = 'tamal.kitchen.station';
/** A ticket waits this long before it turns amber, then red. */
const SLOW_MIN = KITCHEN_SLOW_MIN;
const LATE_MIN = 2 * KITCHEN_SLOW_MIN;
/** "Listo" can be taken back with "Deshacer" for this long before it is saved (#1425). */
export const UNDO_MS = 5_000;

interface Held {
  ticket: KitchenTicketView;
  title: string;
  /** The "Listo" is written; the ticket stays hidden until the list drops it. */
  saved: boolean;
}

function remembered(): string | null {
  try {
    return window.localStorage.getItem(STATION_KEY);
  } catch {
    return null;
  }
}

/** The clock the "hace 6 min" reads, moved on every 20 s. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 20_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/**
 * "Cocina" (TM-1407): the tickets sent to one station, newest last, each with its dishes, the
 * table or order name, the time since it was sent and a big "Listo" that clears it. "Listo" is
 * an order fact (`kitchen_ready`) that syncs like the others, so two screens agree.
 */
export function CocinaScreen() {
  const { orders, weightItems, soldOutItems, kitchen, names, failed } = useKitchenOrders();
  const stations = useStations();
  const commands = useOrderCommands();
  const pos = usePosContext();
  const [vouching, setVouching] = useState<Vouching | null>(null);
  const now = useNow();
  const [picked, setPicked] = useState<string | null>(remembered);
  const [error, setError] = useState<string | null>(null);
  // #1425: "Listo" hides the ticket at once but saves only after UNDO_MS, so a tap on the wrong
  // ticket is taken back with "Deshacer". Leaving the screen saves what is waiting.
  const [held, setHeld] = useState<readonly Held[]>([]);
  const [checking, setChecking] = useState<ReadonlySet<string>>(() => new Set());
  // #1658: "Listas" open in place of the pending tickets, what is being sent back, and the toast.
  const [listasOpen, setListasOpen] = useState(false);
  const [recalling, setRecalling] = useState<ReadonlySet<string>>(() => new Set());
  const [recalled, setRecalled] = useState<string | null>(null);
  const timers = useRef(new Map<string, { timer: number; ticket: KitchenTicketView }>());
  const commandsRef = useRef(commands);
  commandsRef.current = commands;

  const commit = useCallback(async (ticket: KitchenTicketView) => {
    try {
      await commandsRef.current?.markKitchenReady(
        ticket.orderId,
        ticket.stationId,
        ticket.lineIds,
        ticket.remakeIds,
      );
      // Saved: it stays hidden until the list itself no longer has it (no flicker back).
      setHeld((all) => all.map((h) => (h.ticket.key === ticket.key ? { ...h, saved: true } : h)));
    } catch {
      setError(K.failed);
      setHeld((all) => all.filter((h) => h.ticket.key !== ticket.key));
    }
  }, []);
  useEffect(() => {
    const waiting = timers.current;
    return () => {
      for (const { timer, ticket } of waiting.values()) {
        window.clearTimeout(timer);
        // The screen is gone: a failed save leaves the ticket on the wall at the next load.
        void Promise.resolve(
          commandsRef.current?.markKitchenReady(
            ticket.orderId,
            ticket.stationId,
            ticket.lineIds,
            ticket.remakeIds,
          ),
        ).catch(() => undefined);
      }
      waiting.clear();
    };
  }, []);

  const station =
    stations.find((s) => s.id === picked) ??
    stations.find((s) => s.kind === 'kitchen') ??
    stations[0];
  const { timeZone } = useVoidInfo();
  // #1649: a hold on the kitchen is read on the server's clock.
  const serverNow = onServerClock(now);
  const tickets = useMemo(
    () =>
      station === undefined || orders === null
        ? []
        : kitchenTickets(
            orders,
            stations,
            station.id,
            now,
            kitchen,
            weightItems,
            soldOutItems,
            serverNow,
          ),
    [orders, stations, station, now, kitchen, weightItems, soldOutItems, serverNow],
  );
  const scheduled = useMemo(
    () => (orders === null ? [] : heldOrders(orders, serverNow)),
    [orders, serverNow],
  );
  const canFire = pos !== null && hasPermission(pos.permissions, 'pos.sell');
  async function fire(orderId: string) {
    setError(null);
    try {
      await commands?.fireKitchen(orderId);
    } catch {
      setError(K.fireFailed);
    }
  }
  const listas = useMemo(
    () =>
      station === undefined || orders === null
        ? []
        : readyTickets(orders, stations, station.id, now, kitchen, weightItems, serverNow),
    [orders, stations, station, now, kitchen, weightItems, serverNow],
  );
  // The toast "Mesa 2: vuelve a cocina." goes after UNDO_MS, like the "Listo" one.
  useEffect(() => {
    if (recalled === null) return;
    const timer = window.setTimeout(() => {
      setRecalled(null);
    }, UNDO_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [recalled]);

  useEffect(() => {
    const live = new Set(tickets.map((t) => t.key));
    setHeld((all) => {
      const keep = all.filter((h) => !h.saved || live.has(h.ticket.key));
      return keep.length === all.length ? all : keep;
    });
  }, [tickets]);

  if (failed && orders === null) return <p role="alert">{K.readFailed}</p>;
  if (stations.length === 0) return <p className="hint">{K.noStations}</p>;
  if (orders === null || station === undefined) return <p role="status">{K.loading}</p>;

  function ready(ticket: KitchenTicketView) {
    setError(null);
    setHeld((all) => [...all, { ticket, title: orderTitle(ticket.order), saved: false }]);
    const timer = window.setTimeout(() => {
      timers.current.delete(ticket.key);
      void commit(ticket);
    }, UNDO_MS);
    timers.current.set(ticket.key, { timer, ticket });
  }

  // #1547: "Revisado" saves at once (no undo: it only says the kitchen saw the allergy, and a
  // second tap elsewhere changes nothing). Shown as checked while it saves.
  async function check(ticket: KitchenTicketView) {
    setError(null);
    setChecking((all) => new Set(all).add(ticket.key));
    try {
      await commands?.markAllergyChecked(ticket.orderId, ticket.stationId, ticket.allergyLineIds);
    } catch {
      setError(K.checkFailed);
      setChecking((all) => {
        const next = new Set(all);
        next.delete(ticket.key);
        return next;
      });
    }
  }

  // #1658: "Volver a cocina" saves at once (a new fact; a wrong one is undone with "Listo") and
  // shows the pending tickets again, the one sent back in its place by age.
  async function recall(row: ReadyTicketView) {
    setError(null);
    setRecalling((all) => new Set(all).add(row.key));
    // A "Listo" of this screen on the same ticket still in its "Deshacer" time (another screen's
    // cleared it first) is cancelled before the save, so it can't land after the recall unnamed by
    // it; if the save fails the ticket stays in Listas by that other screen's "Listo".
    undo(row.key);
    try {
      if (commands === null) throw new Error('no order commands');
      await commands.recallKitchenReady(row.orderId, row.stationId, row.eventIds);
      // One saved and held hidden must not keep the ticket hidden now that it is back.
      setHeld((all) => all.filter((h) => h.ticket.key !== row.key));
      setRecalled(K.recalled(orderTitle(row.order)));
      setListasOpen(false);
    } catch {
      setError(K.recallFailed);
    } finally {
      setRecalling((all) => {
        const next = new Set(all);
        next.delete(row.key);
        return next;
      });
    }
  }

  function undo(key: string) {
    const waiting = timers.current.get(key);
    if (waiting === undefined) return;
    window.clearTimeout(waiting.timer);
    timers.current.delete(key);
    setHeld((all) => all.filter((h) => h.ticket.key !== key));
  }

  const heldKeys = new Set(held.map((h) => h.ticket.key));
  const shown = tickets.filter((t) => !heldKeys.has(t.key));

  return (
    <section className="cocina" data-testid="cocina" aria-label={K.title}>
      <div className="cocina-bar">
        {stations.length > 1 && (
          <div className="cocina-stations" role="group" aria-label={K.stations}>
            {stations.map((each) => (
              <button
                key={each.id}
                type="button"
                className="cocina-station"
                aria-pressed={each.id === station.id}
                onClick={() => {
                  setPicked(each.id);
                  try {
                    window.localStorage.setItem(STATION_KEY, each.id);
                  } catch {
                    // Storage refused: the choice lasts until the page closes.
                  }
                }}
              >
                {each.name}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          className="cocina-station cocina-listas-chip"
          aria-pressed={listasOpen}
          aria-label={K.listasFor(listas.length)}
          data-testid="cocina-listas-chip"
          onClick={() => {
            setListasOpen((open) => !open);
          }}
        >
          {K.listas}
          {listas.length > 0 && <b className="cocina-listas-count">{listas.length}</b>}
        </button>
        <KitchenSoldOut />
        <span className="cocina-count" role="status">
          {K.count(shown.length)}
        </span>
        {recalled !== null && (
          <p className="cocina-undo" role="status" data-testid="cocina-recalled">
            <span>{recalled}</span>
          </p>
        )}
        {held
          .filter((h) => !h.saved)
          .map((h) => (
            <p key={h.ticket.key} className="cocina-undo" role="status">
              <span>{K.readyDone(h.title)}</span>
              <button
                type="button"
                className="cocina-undo-button"
                onClick={() => {
                  undo(h.ticket.key);
                }}
              >
                {K.undo}
              </button>
            </p>
          ))}
      </div>
      {error !== null && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {/* "Programados" stays above the live tickets; "Listas" (#1658) shows in their place alone. */}
      {!listasOpen && scheduled.length > 0 && (
        <section className="cocina-held" data-testid="cocina-held" aria-label={K.held}>
          <h2 className="cocina-held-title">{K.held}</h2>
          <ul className="cocina-held-list">
            {scheduled.map((row) => {
              const title = `${orderTitle(row.order)} · ${row.order.folio}`;
              const fires = fireClock(row.order, timeZone);
              return (
                <li key={row.orderId} className="cocina-held-row" data-order={row.orderId}>
                  <strong className="cocina-held-name">{title}</strong>
                  <span>{K.pickup(pickupClock(row.order, timeZone) ?? '')}</span>
                  <span>{fires === null ? K.firesOnSync : K.fires(fires)}</span>
                  <span>{K.dishes(row.dishes)}</span>
                  {canFire && (
                    <button
                      type="button"
                      className="cocina-held-fire"
                      aria-label={K.fireNowFor(title)}
                      onClick={() => {
                        void fire(row.orderId);
                      }}
                    >
                      {K.fireNow}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {listasOpen ? (
        <ListasPanel
          rows={listas}
          now={now}
          recalling={recalling}
          onRecall={(row) => {
            void recall(row);
          }}
          onClose={() => {
            setListasOpen(false);
          }}
        />
      ) : shown.length === 0 ? (
        <div className="cocina-empty" data-testid="cocina-empty">
          <strong>{K.empty}</strong>
          <span>{K.emptyHint}</span>
        </div>
      ) : (
        <ol className="cocina-list">
          {shown.map((ticket) => {
            const minutes = minutesSince(ticket.sentAt, now);
            const title = orderTitle(ticket.order);
            return (
              <li
                key={ticket.key}
                className="cocina-ticket"
                data-testid="cocina-ticket"
                data-order={ticket.orderId}
                data-pace={minutes >= LATE_MIN ? 'late' : minutes >= SLOW_MIN ? 'slow' : 'ok'}
              >
                <header className="cocina-head">
                  <strong className="cocina-title">{title}</strong>
                  {ticket.pickupMs === null ? (
                    <span className="cocina-age">{K.ago(minutes)}</span>
                  ) : (
                    <span className="cocina-age cocina-pickup" data-testid="cocina-pickup">
                      {K.pickup(clockOf(new Date(ticket.pickupMs).toISOString(), timeZone))}
                    </span>
                  )}
                  {ticket.remake !== null ? (
                    <span className="cocina-tag is-remake" data-testid="cocina-remake-tag">
                      {K.remakeTag}
                    </span>
                  ) : (
                    ticket.addition && <span className="cocina-tag">{K.addition}</span>
                  )}
                  {ticket.allergyLineIds.length > 0 && (
                    <span className="cocina-tag is-allergy" data-testid="cocina-allergy-tag">
                      {K.allergyTag}
                    </span>
                  )}
                </header>
                {ticket.remake?.replaces === true && (
                  <p className="cocina-remake-replaces" data-testid="cocina-remake-replaces">
                    {K.remakeReplaces}
                  </p>
                )}
                <ul className="cocina-lines">
                  {ticket.lines.map((line) => (
                    <li
                      key={line.id}
                      className="cocina-line"
                      data-voided={line.voided}
                      data-replaced={line.replaced}
                    >
                      <span className="cocina-dish">
                        <b>{line.qty}</b>{' '}
                        {line.voided || line.replaced ? <s>{line.name}</s> : line.name}
                      </span>
                      {line.voided && <span className="cocina-void">{K.doNotMake}</span>}
                      {line.replaced && !line.voided && (
                        <span className="cocina-replaced" data-testid="cocina-replaced">
                          {K.replacedTag}
                        </span>
                      )}
                      {line.soldOut && (
                        <span className="cocina-void" data-testid="cocina-sold-out">
                          {K.soldOut}
                        </span>
                      )}
                      {line.modifiers.map((modifier) => (
                        <span key={modifier} className="cocina-mod">
                          + {modifier}
                        </span>
                      ))}
                      {line.allergy !== null && !line.voided && (
                        <span className="cocina-allergy" data-testid="cocina-allergy">
                          {K.allergy(line.allergy)}
                        </span>
                      )}
                      {line.note !== null && <span className="cocina-note">{line.note}</span>}
                      {line.seat !== null && (
                        <span className="cocina-seat">{K.seat(line.seat)}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {ticket.remake?.change != null && (
                  <p className="cocina-remake-line" data-testid="cocina-remake-change">
                    {K.remakeChange(ticket.remake.change)}
                  </p>
                )}
                {ticket.remake?.reason != null && (
                  <p className="cocina-remake-reason" data-testid="cocina-remake-reason">
                    {K.remakeReason(ticket.remake.reason)}
                  </p>
                )}
                {ticket.doubtful.map((doubt) => {
                  const what = doubt.kind === 'kitchen_ready' ? K.ready : K.check;
                  const who = names.get(doubt.by) ?? K.someone;
                  return (
                    <p key={doubt.eventId} className="cocina-doubt" data-testid="cocina-doubt">
                      <span>{K.doubt(what, who)}</span>
                      {pos !== null && (
                        <button
                          type="button"
                          className="cocina-doubt-button"
                          aria-label={K.vouchFor(what, who)}
                          onClick={() => {
                            setVouching({
                              orderId: ticket.orderId,
                              eventId: doubt.eventId,
                              what,
                              who,
                            });
                          }}
                        >
                          {K.vouch}
                        </button>
                      )}
                    </p>
                  );
                })}
                {ticket.allergyLineIds.length > 0 &&
                  (ticket.allergyChecked || checking.has(ticket.key) ? (
                    <p className="cocina-checked" role="status" data-testid="cocina-checked">
                      {K.checked}
                    </p>
                  ) : (
                    <button
                      type="button"
                      className="cocina-check"
                      aria-label={K.checkFor(title)}
                      onClick={() => {
                        void check(ticket);
                      }}
                    >
                      {K.check}
                    </button>
                  ))}
                <button
                  type="button"
                  className="cocina-ready"
                  aria-label={K.readyFor(title)}
                  onClick={() => {
                    ready(ticket);
                  }}
                >
                  {K.ready}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {vouching !== null && pos !== null && (
        <VouchSheet
          what={vouching.what}
          name={vouching.who}
          authority={pos.authority}
          onConfirm={async (manager, keys) => {
            if (commands === null) throw new Error('no order commands');
            await commands.vouchEvent(vouching.orderId, vouching.eventId, {
              staffId: manager.id,
              keys,
            });
            setVouching(null);
          }}
          onClose={() => {
            setVouching(null);
          }}
        />
      )}
    </section>
  );
}
