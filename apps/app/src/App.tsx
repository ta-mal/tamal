import { drawerKickBytes, PAPER_58MM, PAPER_80MM, renderKitchenTicket } from '@tamal/escpos';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { getApiBaseUrl, SELFTEST_PRINTER, setApiBaseUrl } from './config';
import { openLocalDb } from './db/open';
import {
  addDraftLine,
  clearDraft,
  listDraft,
  loadLocalState,
  type LocalMenuItem,
  type LocalState,
  saveSnapshot,
} from './db/store';
import type { LocalDb } from './db/types';
import { getPref, setPref } from './prefs';
import { ticketFromDraft } from './printing/ticket';
import { parsePrinterAddress, PrintUnavailableError, sendToPrinter } from './printing/transport';
import { es, formatCentavos, formatTime } from './strings';

type SyncStatus = 'starting' | 'syncing' | 'upToDate' | 'offline';
interface Notice {
  kind: 'ok' | 'error';
  text: string;
}

/** Saves one dish to the test order and reports how long the tap took, write and read back. */
async function addAndMeasure(db: LocalDb, item: LocalMenuItem) {
  const started = performance.now();
  await addDraftLine(db, item, new Date());
  const lines = await listDraft(db);
  return { lines, ms: Math.round(performance.now() - started) };
}

/** How many copies of the menu the "menú grande" switch shows, to try scrolling a long list. */
const BIG_MENU_COPIES = 40;

/**
 * The one screen of the stack proof: the menu from the local database, a test order saved on
 * the device, and a ticket sent to a network printer.
 *
 * It sets the layout pattern for the real shell (#139): one column on a phone with the order
 * pinned at the bottom, two columns when there is room (tablet in landscape, desktop).
 */
export function App() {
  const [db, setDb] = useState<LocalDb | null>(null);
  const [state, setState] = useState<LocalState | null>(null);
  const [status, setStatus] = useState<SyncStatus>('starting');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [lastTapMs, setLastTapMs] = useState<number | null>(null);
  const [printer, setPrinter] = useState(() => getPref('printer') ?? SELFTEST_PRINTER ?? '');
  const [paper, setPaper] = useState(() => getPref('paper') ?? '80');
  const [bigMenu, setBigMenu] = useState(() => getPref('bigMenu') === '1');
  const [apiUrl, setApiUrl] = useState(getApiBaseUrl);
  const selfTestDone = useRef(false);

  /** Downloads `/v1/me` and the snapshot, stores them, then shows what the database holds. */
  const refresh = useCallback(async (database: LocalDb) => {
    setStatus('syncing');
    try {
      const me = await api.call('getMe');
      const location = me.locations[0];
      if (!location) throw new Error('The user has no location.');
      const snapshot = await api.call('getPosSnapshot', { query: { location_id: location.id } });
      await saveSnapshot(database, me, snapshot, new Date());
      setState(await loadLocalState(database));
      setStatus('upToDate');
    } catch {
      // No network, or no server: keep working with what the device already has.
      setStatus('offline');
    }
  }, []);

  useEffect(() => {
    const run = { cancelled: false };
    void (async () => {
      try {
        const database = await openLocalDb();
        if (run.cancelled) return;
        setDb(database);
        // Local first: the screen is usable before the network answers, or if it never does.
        setState(await loadLocalState(database));
        await refresh(database);
      } catch (error) {
        setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
      }
    })();
    return () => {
      run.cancelled = true;
    };
  }, [refresh]);

  const visibleItems = useMemo(() => {
    const items = (state?.items ?? []).filter(
      (item) => category === null || item.category_id === category,
    );
    if (!bigMenu) return items.map((item) => ({ key: item.id, item }));
    return Array.from({ length: BIG_MENU_COPIES }, (_, copy) =>
      items.map((item) => ({ key: `${item.id}-${copy}`, item })),
    ).flat();
  }, [state, category, bigMenu]);

  const draft = state?.draft ?? [];
  const total = draft.reduce((sum, line) => sum + line.unit_price, 0);

  const addItem = async (item: LocalMenuItem) => {
    if (!db) return;
    const { lines, ms } = await addAndMeasure(db, item);
    setState((current) => (current ? { ...current, draft: lines } : current));
    setLastTapMs(ms);
  };

  const emptyOrder = async () => {
    if (!db) return;
    await clearDraft(db);
    setState((current) => (current ? { ...current, draft: [] } : current));
    setNotice(null);
  };

  const send = useCallback(
    async (bytes: Uint8Array, describe: (target: string, sent: number) => string) => {
      const address = parsePrinterAddress(printer);
      if (!address) {
        setNotice({ kind: 'error', text: es.print.noPrinter });
        return;
      }
      try {
        const sent = await sendToPrinter(address, bytes);
        setNotice({ kind: 'ok', text: describe(`${address.host}:${address.port}`, sent) });
      } catch (error) {
        const text =
          error instanceof PrintUnavailableError
            ? es.print.browser
            : es.print.failed(error instanceof Error ? error.message : String(error));
        setNotice({ kind: 'error', text });
      }
    },
    [printer],
  );

  const printOrder = useCallback(
    async (lines: LocalState['draft']) => {
      if (lines.length === 0) {
        setNotice({ kind: 'error', text: es.print.emptyOrder });
        return;
      }
      const stationId = lines[0]?.station_id;
      const station = state?.stations.find((s) => s.id === stationId)?.name ?? es.defaultStation;
      const ticket = ticketFromDraft(lines, {
        station,
        destination: es.table,
        firstNote: es.testNote,
        waiter: state?.me?.user.name ?? null,
        now: new Date(),
      });
      const profile = paper === '58' ? PAPER_58MM : PAPER_80MM;
      await send(renderKitchenTicket(ticket, { profile }), (target, sent) =>
        es.print.sent(sent, target),
      );
    },
    [state, paper, send],
  );

  // Verification builds only: once there is a menu, save two dishes and print them.
  useEffect(() => {
    if (!SELFTEST_PRINTER || selfTestDone.current || !db || !state || status === 'starting') return;
    if (status === 'syncing' || state.items.length === 0) return;
    selfTestDone.current = true;
    void (async () => {
      const [first, second] = state.items;
      if (state.draft.length === 0 && first) {
        await addDraftLine(db, first, new Date());
        await addDraftLine(db, first, new Date());
        if (second) await addDraftLine(db, second, new Date());
      }
      const lines = await listDraft(db);
      setState((current) => (current ? { ...current, draft: lines } : current));
      await printOrder(lines);
    })();
  }, [db, state, status, printOrder]);

  const saveSettings = () => {
    setApiBaseUrl(apiUrl);
    setPref('printer', printer.trim());
    setPref('paper', paper);
    setPref('bigMenu', bigMenu ? '1' : '0');
    if (db) void refresh(db);
  };

  const me = state?.me;
  const hasData = (state?.items.length ?? 0) > 0;

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <strong>{es.appName}</strong>
          <span className="tag">{es.proofTag}</span>
        </div>
        <span className={`status status-${status}`} role="status">
          {es.status[status]}
        </span>
      </header>

      <main className="menu-pane">
        {me && (
          <p className="who">
            <strong>{me.tenant.name}</strong>
            {state.location ? ` · ${state.location.name}` : ''}
            <br />
            {me.user.name} · {es.roles[me.role] ?? me.role}
          </p>
        )}
        <div className="saved">
          <span>
            {state?.fetchedAt
              ? es.savedAt(formatTime(state.fetchedAt))
              : status === 'starting' || status === 'syncing'
                ? es.status[status]
                : es.noLocalData}
          </span>
          <button
            type="button"
            className="ghost"
            disabled={!db || status === 'syncing'}
            onClick={() => db && void refresh(db)}
          >
            {es.refresh}
          </button>
        </div>
        {db && !db.persistent && <p className="warning">{es.notPersistent}</p>}

        {hasData && (
          <>
            <nav className="chips" aria-label="Categorías">
              <button
                type="button"
                className={category === null ? 'chip on' : 'chip'}
                onClick={() => {
                  setCategory(null);
                }}
              >
                {es.allCategories}
              </button>
              {state?.categories.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  className={category === c.id ? 'chip on' : 'chip'}
                  onClick={() => {
                    setCategory(c.id);
                  }}
                >
                  {c.name}
                </button>
              ))}
            </nav>

            <div className="items">
              {visibleItems.map(({ key, item }) => (
                <button
                  type="button"
                  key={key}
                  className="item"
                  disabled={!item.is_available}
                  onClick={() => void addItem(item)}
                >
                  <span className="item-name">{item.name}</span>
                  <span className="item-price">
                    {item.is_available ? formatCentavos(item.price) : es.unavailable}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        <details className="settings">
          <summary>{es.settings.title}</summary>
          <label>
            {es.settings.apiUrl}
            <input
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={apiUrl}
              onChange={(event) => {
                setApiUrl(event.target.value);
              }}
            />
          </label>
          <label>
            {es.settings.printer}
            <input
              type="text"
              inputMode="decimal"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="192.168.1.50"
              value={printer}
              onChange={(event) => {
                setPrinter(event.target.value);
              }}
            />
            <small>{es.settings.printerHint}</small>
          </label>
          <label>
            {es.settings.paper}
            <select
              value={paper}
              onChange={(event) => {
                setPaper(event.target.value);
              }}
            >
              <option value="80">{es.settings.paper80}</option>
              <option value="58">{es.settings.paper58}</option>
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={bigMenu}
              onChange={(event) => {
                setBigMenu(event.target.checked);
              }}
            />
            {es.settings.bigMenu}
          </label>
          <button type="button" className="primary" onClick={saveSettings}>
            {es.settings.save}
          </button>
          {db && <small className="engine">{db.engine}</small>}
        </details>
      </main>

      <aside className="order-pane" aria-label={es.order.title}>
        <div className="order-head">
          <h2>{es.order.title}</h2>
          <button
            type="button"
            className="ghost"
            disabled={draft.length === 0}
            onClick={() => void emptyOrder()}
          >
            {es.order.clear}
          </button>
        </div>
        {draft.length === 0 ? (
          <p className="order-empty">{es.order.empty}</p>
        ) : (
          <ol className="order-lines">
            {draft.map((line) => (
              <li key={line.id}>
                <span>{line.name}</span>
                <span>{formatCentavos(line.unit_price)}</span>
              </li>
            ))}
          </ol>
        )}
        {lastTapMs !== null && <p className="tap">{es.order.lastTap(lastTapMs)}</p>}
        {notice && (
          <p className={`notice notice-${notice.kind}`} role="alert">
            {notice.text}
          </p>
        )}
        <div className="order-total">
          <span>{es.order.total}</span>
          <strong>{formatCentavos(total)}</strong>
        </div>
        <div className="order-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => void send(drawerKickBytes(), (target) => es.print.drawerSent(target))}
          >
            {es.order.openDrawer}
          </button>
          <button type="button" className="primary" onClick={() => void printOrder(draft)}>
            {es.order.print}
          </button>
        </div>
      </aside>
    </div>
  );
}
