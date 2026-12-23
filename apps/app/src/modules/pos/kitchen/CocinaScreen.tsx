import { useEffect, useMemo, useState } from 'react';
import { kitchenTickets, minutesSince, type KitchenTicketView } from '../../../local/kitchenDocs';
import { useOrderCommands } from '../../../local/orderStore';
import { useStations } from '../../../local/useStations';
import { useKitchenOrders } from '../../../local/useKitchen';
import { orderTitle } from '../orders';
import { K } from './kitchenStrings';
import './kitchen.css';

const STATION_KEY = 'tamal.kitchen.station';
/** A ticket waits this long before it turns amber, then red. */
const SLOW_MIN = 10;
const LATE_MIN = 20;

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
  const { orders, weightItems, failed } = useKitchenOrders();
  const stations = useStations();
  const commands = useOrderCommands();
  const now = useNow();
  const [picked, setPicked] = useState<string | null>(remembered);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const station =
    stations.find((s) => s.id === picked) ??
    stations.find((s) => s.kind === 'kitchen') ??
    stations[0];
  const tickets = useMemo(
    () =>
      station === undefined || orders === null
        ? []
        : kitchenTickets(orders, stations, station.id, now, weightItems),
    [orders, stations, station, now, weightItems],
  );

  if (failed && orders === null) return <p role="alert">{K.readFailed}</p>;
  if (stations.length === 0) return <p className="hint">{K.noStations}</p>;
  if (orders === null || station === undefined) return <p role="status">{K.loading}</p>;

  async function ready(ticket: KitchenTicketView) {
    setBusy(ticket.key);
    setError(null);
    try {
      await commands?.markKitchenReady(ticket.orderId, ticket.stationId, ticket.lineIds);
    } catch {
      setError(K.failed);
    } finally {
      setBusy(null);
    }
  }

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
        <span className="cocina-count" role="status">
          {K.count(tickets.length)}
        </span>
      </div>
      {error !== null && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {tickets.length === 0 ? (
        <div className="cocina-empty" data-testid="cocina-empty">
          <strong>{K.empty}</strong>
          <span>{K.emptyHint}</span>
        </div>
      ) : (
        <ol className="cocina-list">
          {tickets.map((ticket) => {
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
                  <span className="cocina-age">{K.ago(minutes)}</span>
                  {ticket.addition && <span className="cocina-tag">{K.addition}</span>}
                </header>
                <ul className="cocina-lines">
                  {ticket.lines.map((line) => (
                    <li key={line.id} className="cocina-line" data-voided={line.voided}>
                      <span className="cocina-dish">
                        <b>{line.qty}</b> {line.voided ? <s>{line.name}</s> : line.name}
                      </span>
                      {line.voided && <span className="cocina-void">{K.doNotMake}</span>}
                      {line.modifiers.map((modifier) => (
                        <span key={modifier} className="cocina-mod">
                          + {modifier}
                        </span>
                      ))}
                      {line.note !== null && <span className="cocina-note">{line.note}</span>}
                      {line.seat !== null && (
                        <span className="cocina-seat">{K.seat(line.seat)}</span>
                      )}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="cocina-ready"
                  aria-label={K.readyFor(title)}
                  disabled={busy === ticket.key}
                  onClick={() => void ready(ticket)}
                >
                  {K.ready}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
