import type { MenuItem, ModifierGroup, Order } from '@tamal/api-client';
import { drawerKickBytes, PAPER_58MM, PAPER_80MM, renderKitchenTicket } from '@tamal/escpos';
import { isPosError } from '@tamal/pos-documents';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { paths } from '../../app/paths';
import { useServices } from '../../app/services';
import { getApiBaseUrl, SELFTEST_PRINTER, setApiBaseUrl } from '../../config';
import type { DraftLine } from '../../db/store';
import { type DatabaseInfo, type PosCommands, q } from '../../local/index';
import { useLocal, useSyncStatus } from '../../local/react';
import { selfTestSecureStore } from '../../pairing/selfTest';
import { usePairing } from '../../pairing/usePairing';
import { getPref, setPref } from '../../prefs';
import { selfTestConversation } from '../../printing/selfTest';
import { ticketFromDraft } from '../../printing/ticket';
import {
  parsePrinterAddress,
  PrintUnavailableError,
  sendToPrinter,
} from '../../printing/transport';
import { useSessionState } from '../../session/useSession';
import { useDocumentTitle } from '../../shell/ScreenHeader';
import { es, formatCentavos, formatTime } from '../../strings';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { LocalDataPanel } from './LocalDataPanel';
import './diagnostics.css';

type Pill = keyof typeof es.status;
interface Notice {
  kind: 'ok' | 'error';
  text: string;
}

/** How many copies of the menu the "menú grande" switch shows, to try scrolling a long list. */
const BIG_MENU_COPIES = 40;

/** Why the test order is cancelled when it is emptied. A reason code of the contract's shape. */
const TEST_REASON = 'prueba';

/**
 * A dish as it can be tapped here, with no questions asked: each group that requires a choice
 * gets its first option. The real order screen (#165) asks the person.
 */
function firstChoices(item: MenuItem, groups: readonly ModifierGroup[]) {
  const options: { optionId: string; qty: number }[] = [];
  for (const id of item.modifier_group_ids ?? []) {
    const group = groups.find((each) => each.id === id);
    const first = group?.options.find((option) => option.is_active !== false);
    const needed = group?.min_select ?? 0;
    if (first !== undefined && needed > 0) options.push({ optionId: first.id, qty: needed });
  }
  return options;
}

/** The diagnostics screen's own order: an open one, made on this device, that says so. */
function isTestOrder(order: Order, deviceId: string | null): boolean {
  return order.note === es.order.title && order.device_id === deviceId;
}

/** How long `work` took, in whole milliseconds. */
async function measured(work: () => Promise<void>): Promise<number> {
  const started = performance.now();
  await work();
  return Math.round(performance.now() - started);
}

/** The lines still on an order, as the ticket of the proof reads them. */
function draftOf(order: Order | null | undefined): DraftLine[] {
  return (order?.lines ?? [])
    .filter((line) => line.void == null)
    .map((line) => ({
      id: line.id,
      menu_item_id: line.menu_item_id,
      name: line.name,
      unit_price: line.amounts.gross,
      station_id: line.station_id ?? null,
      created_at: line.created_at,
    }));
}

/**
 * The device check: the stack proof of #138, kept as a screen, now on the app's real local
 * database (#142). It takes the snapshot, shows the menu from the device, saves a test order
 * through the write layer and sends a ticket to a network printer. The hardware checklist
 * (docs/tamal/04-client-stack.md, section 9) is done here, and the desktop builds run it by
 * themselves in CI (`scripts/desktop-smoke.mjs`).
 *
 * It is outside the frame and needs no login: on a new device it is where the server's
 * address is set, before anyone can sign in. It is not a POS screen and no screen copies it.
 *
 * The test order is a real order of the device: it goes through the same commands as a sale
 * and waits in the outbox like one. Emptying it cancels it.
 */
export function DiagnosticsScreen() {
  const { api, local, sync, pairing, platform } = useServices();
  const pairingState = usePairing();
  const session = useSessionState();
  const syncStatus = useSyncStatus();
  const [database, setDatabase] = useState<DatabaseInfo | null>(null);
  const [connectFailed, setConnectFailed] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [lastTapMs, setLastTapMs] = useState<number | null>(null);
  const [printer, setPrinter] = useState(() => getPref('printer') ?? SELFTEST_PRINTER ?? '');
  const [paper, setPaper] = useState(() => getPref('paper') ?? '80');
  const [bigMenu, setBigMenu] = useState(() => getPref('bigMenu') === '1');
  const [apiUrl, setApiUrl] = useState(getApiBaseUrl);
  const selfTestDone = useRef(false);
  useDocumentTitle(es.proofTag);

  // Everything on screen comes from the device, and follows it: a pull that brings a new
  // price changes the menu here without anyone asking.
  const status = useLocal(q.status());
  const menu = useLocal(q.menu());
  const staff = useLocal(q.staff());
  const stations = useLocal(q.stations());
  // The test order is found on the device, not remembered by the screen: the open order of
  // this device that says it is one. So it is there again after the app is closed, or killed.
  const openOrders = useLocal(q.openOrders());
  const deviceId = status.data?.device?.deviceId ?? null;
  const order = useMemo(
    () => openOrders.data?.find((each) => isTestOrder(each, deviceId)) ?? null,
    [openOrders.data, deviceId],
  );
  const draft = useMemo(() => draftOf(order), [order]);

  // Who the test order is made by: the person signed in, or with nobody signed in (a new
  // device, the unattended check) the first person of the snapshot.
  const staffId = session.status === 'signedIn' ? session.user.id : (staff.data?.[0]?.id ?? null);
  const pos: PosCommands | null = useMemo(
    () => (staffId === null ? null : local.actingAs(staffId)),
    [local, staffId],
  );

  /**
   * TEMPORARY, until a device is paired (#141): the device adopts the first location of
   * whoever the server says is asking. From then on the sync engine keeps it up to date.
   */
  const connect = useCallback(async (): Promise<boolean> => {
    if (pairing.context() !== null) return true;
    try {
      // The device first: it knows its location from the snapshot it holds, network or not.
      const held = (await local.read(q.status())).location;
      const location = held ?? (await api.call('getMe')).locations[0];
      if (!location) throw new Error('The user has no location.');
      await pairing.connect(location.id);
      setConnectFailed(false);
      return true;
    } catch {
      // No network, or no server, and nothing on the device yet.
      setConnectFailed(true);
      return false;
    }
  }, [api, local, pairing]);

  useEffect(() => {
    const run = { cancelled: false };
    void (async () => {
      try {
        const info = await local.ready();
        if (run.cancelled) return;
        setDatabase(info);
        await connect();
      } catch (error) {
        setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
      }
    })();
    return () => {
      run.cancelled = true;
    };
  }, [local, connect]);

  const refresh = async () => {
    if (await connect()) await sync.refreshSnapshot();
  };

  const pill: Pill =
    database === null
      ? 'starting'
      : syncStatus === 'off'
        ? connectFailed
          ? 'offline'
          : 'starting'
        : syncStatus === 'noData'
          ? 'offline'
          : syncStatus;

  const visibleItems = useMemo(() => {
    const items = (menu.data?.items ?? []).filter(
      (item) => category === null || item.category_id === category,
    );
    if (!bigMenu) return items.map((item) => ({ key: item.id, item }));
    return Array.from({ length: BIG_MENU_COPIES }, (_, copy) =>
      items.map((item) => ({ key: `${item.id}-${copy}`, item })),
    ).flat();
  }, [menu.data, category, bigMenu]);

  // The taps on the test order, one at a time and in order. The first tap opens the order and
  // the second must add to that same order, however fast it comes: each waits for the one
  // before it, and looks the test order up on the device only when its turn arrives.
  const turn = useRef<Promise<unknown>>(Promise.resolve());

  /**
   * Adds a dish to the test order (opening it when there is none). Gives the order back, and
   * how long the dish took: saved through the write layer, then read back from the disk.
   */
  const addToOrder = useCallback(
    (commands: PosCommands, item: MenuItem): Promise<{ order: Order; ms: number }> => {
      const options = firstChoices(item, menu.data?.modifierGroups ?? []);
      const work = async () => {
        const device = await local.device.identity();
        const open = await local.read(q.openOrders());
        const mine =
          open.find((each) => isTestOrder(each, device.deviceId)) ??
          (await commands.openOrder({ channel: 'counter', note: es.order.title }));
        let saved = mine;
        const ms = await measured(async () => {
          saved = await commands.addLine(mine.id, { menuItemId: item.id, options });
          await local.read(q.order(mine.id));
        });
        return { order: saved, ms };
      };
      const mine = turn.current.then(work, work);
      turn.current = mine.catch(() => undefined);
      return mine;
    },
    [local, menu.data],
  );

  /** One tap. */
  const addItem = async (item: MenuItem) => {
    if (pos === null) return;
    try {
      setLastTapMs((await addToOrder(pos, item)).ms);
    } catch (error) {
      setNotice({
        kind: 'error',
        text: isPosError(error) || error instanceof Error ? error.message : String(error),
      });
    }
  };

  const emptyOrder = async () => {
    if (pos === null || order === null) return;
    await pos.cancelOrder(order.id, { reasonCode: TEST_REASON });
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

  const waiter =
    session.status === 'signedIn'
      ? session.user.name
      : (staff.data?.find((person) => person.id === staffId)?.display_name ?? null);

  const printOrder = useCallback(
    async (lines: readonly DraftLine[]) => {
      if (lines.length === 0) {
        setNotice({ kind: 'error', text: es.print.emptyOrder });
        return;
      }
      const stationId = lines[0]?.station_id;
      const station =
        stations.data?.find((each) => each.id === stationId)?.name ?? es.defaultStation;
      const ticket = ticketFromDraft(lines, {
        station,
        destination: es.table,
        firstNote: es.testNote,
        waiter,
        now: new Date(),
      });
      const profile = paper === '58' ? PAPER_58MM : PAPER_80MM;
      await send(renderKitchenTicket(ticket, { profile }), (target, sent) =>
        es.print.sent(sent, target),
      );
    },
    [stations.data, waiter, paper, send],
  );

  // Verification builds only: once there is a menu, save three dishes and print them.
  const settled = syncStatus === 'upToDate' || syncStatus === 'offline';
  const items = menu.data?.items;
  const [burstNow, setBurstNow] = useState(false);
  useEffect(() => {
    if (!SELFTEST_PRINTER || selfTestDone.current || pos === null || !settled) return;
    if (items === undefined || items.length === 0 || openOrders.isPending) return;
    selfTestDone.current = true;
    void (async () => {
      const available = items.filter((item) => item.is_available !== false);
      const [first, second] = available;
      let current = order;
      if (draftOf(current).length === 0 && first) {
        await addToOrder(pos, first);
        current = (await addToOrder(pos, first)).order;
        if (second) current = (await addToOrder(pos, second)).order;
      }
      await printOrder(draftOf(current));
      // Then the way back: a page through the real driver, which listens to the printer.
      const address = parsePrinterAddress(SELFTEST_PRINTER);
      if (address) await selfTestConversation(platform.printer, address).catch(() => undefined);
      // #141: then the protected store of this system, through the same door the device
      // credential uses, and its verdict as one more page.
      if (address) {
        await selfTestSecureStore(platform.secrets, platform.printer, address).catch(
          () => undefined,
        );
      }
      // Then write without pause: the script that runs this build kills it in the middle.
      setBurstNow(true);
    })();
  }, [pos, settled, items, openOrders.isPending, order, addToOrder, printOrder, platform]);

  // #141: a paired device keeps the server it was paired with. Its credential is only ever
  // sent there, so the address cannot be changed from under it: un-pair first.
  const serverFixed = pairingState.status === 'paired' && !pairingState.revoked;
  const tenantName = session.status === 'signedIn' ? session.user.tenant.name : '';

  const saveSettings = () => {
    if (!serverFixed) setApiBaseUrl(apiUrl);
    setPref('printer', printer.trim());
    setPref('paper', paper);
    setPref('bigMenu', bigMenu ? '1' : '0');
    void refresh();
  };

  const location = status.data?.location ?? null;
  const hasData = (items?.length ?? 0) > 0;
  const waiting = pill === 'starting' || pill === 'syncing';

  return (
    <div className="diag">
      <header className="diag-top">
        <Link to={paths.home} className="icon-btn" aria-label={es.common.back}>
          <Icon name="back" />
        </Link>
        <div className="diag-brand">
          <h1>{es.proofTag}</h1>
          <small>{es.diagnosticsLead}</small>
        </div>
        <span className={`diag-status diag-status-${pill}`} role="status">
          {es.status[pill]}
        </span>
      </header>

      <main className="diag-menu">
        {location && (
          <p className="diag-who">
            {/* A person who entered with a PIN has no restaurant name yet (#141): the location. */}
            <strong>{(session.status === 'signedIn' && tenantName) || location.name}</strong>
            {session.status === 'signedIn' && tenantName !== '' ? ` · ${location.name}` : ''}
            {session.status === 'signedIn' && (
              <>
                <br />
                {session.user.name} · {es.roles[session.user.role]}
              </>
            )}
          </p>
        )}
        <div className="diag-saved">
          <span>
            {status.data?.snapshotAt
              ? es.savedAt(formatTime(status.data.snapshotAt))
              : waiting
                ? es.status[pill]
                : es.noLocalData}
          </span>
          <Button
            variant="quiet"
            disabled={database === null || pill === 'syncing'}
            onClick={() => void refresh()}
          >
            {es.refresh}
          </Button>
        </div>
        {database && !database.persistent && <p className="diag-warning">{es.notPersistent}</p>}

        {hasData && (
          <>
            <nav className="diag-chips" aria-label={es.categories}>
              <button
                type="button"
                className="diag-chip"
                aria-pressed={category === null}
                onClick={() => {
                  setCategory(null);
                }}
              >
                {es.allCategories}
              </button>
              {menu.data?.categories.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  className="diag-chip"
                  aria-pressed={category === c.id}
                  onClick={() => {
                    setCategory(c.id);
                  }}
                >
                  {c.name}
                </button>
              ))}
            </nav>

            <div className="diag-items">
              {visibleItems.map(({ key, item }) => (
                <button
                  type="button"
                  key={key}
                  className="diag-item"
                  disabled={item.is_available === false || pos === null}
                  onClick={() => void addItem(item)}
                >
                  <span className="diag-item-name">{item.name}</span>
                  <span className="diag-item-price">
                    {item.is_available === false ? es.unavailable : formatCentavos(item.price)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        <details className="diag-settings">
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
              readOnly={serverFixed}
              onChange={(event) => {
                setApiUrl(event.target.value);
              }}
            />
            {serverFixed && <small>{es.settings.apiUrlPaired}</small>}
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
          <label className="diag-check">
            <input
              type="checkbox"
              checked={bigMenu}
              onChange={(event) => {
                setBigMenu(event.target.checked);
              }}
            />
            {es.settings.bigMenu}
          </label>
          <Button variant="primary" onClick={saveSettings}>
            {es.settings.save}
          </Button>
        </details>

        <LocalDataPanel
          database={database}
          pos={pos}
          menu={menu.data ?? null}
          startBurst={burstNow}
        />
      </main>

      <aside className="diag-order" aria-label={es.order.title}>
        <div className="diag-order-head">
          <h2>{es.order.title}</h2>
          <Button variant="quiet" disabled={order === null} onClick={() => void emptyOrder()}>
            {es.order.clear}
          </Button>
        </div>
        {draft.length === 0 ? (
          <p className="diag-order-empty">{es.order.empty}</p>
        ) : (
          <ol className="diag-order-lines">
            {draft.map((line) => (
              <li key={line.id}>
                <span>{line.name}</span>
                <span>{formatCentavos(line.unit_price)}</span>
              </li>
            ))}
          </ol>
        )}
        {lastTapMs !== null && <p className="diag-tap">{es.order.lastTap(lastTapMs)}</p>}
        {notice && (
          <p className={notice.kind === 'ok' ? 'note note-ok' : 'note note-danger'} role="alert">
            {notice.text}
          </p>
        )}
        <div className="diag-order-total">
          <span>{es.order.total}</span>
          {/* The total is the order's own, from the money rules: nothing is added up here. */}
          <strong>{formatCentavos(order?.totals.total ?? 0)}</strong>
        </div>
        <div className="diag-order-actions">
          <Button
            size="lg"
            onClick={() => void send(drawerKickBytes(), (target) => es.print.drawerSent(target))}
          >
            {es.order.openDrawer}
          </Button>
          <Button variant="primary" size="lg" onClick={() => void printOrder(draft)}>
            {es.order.print}
          </Button>
        </div>
      </aside>
    </div>
  );
}
