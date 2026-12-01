import { useCallback, useEffect, useRef, useState } from 'react';
import { useServices } from '../../app/services';
import {
  type CheckReport,
  type DatabaseInfo,
  type LocalStore,
  type Menu,
  type PosCommands,
  q,
} from '../../local/index';
import { useLocal, useSync } from '../../local/react';
import { usePairing } from '../../pairing/usePairing';
import { es, formatTime } from '../../strings';
import { Button } from '../../ui/Button';

/** How long "Prueba de escritura" writes for. */
const BURST_MS = 10_000;
/** Lines on one order before the burst moves to a new one: a large order, not an absurd one. */
const BURST_LINES = 40;
const TEST_REASON = 'prueba';
/** The server flags a device that is this far from its clock (contract section 5.2). */
const CLOCK_LIMIT_MS = 5 * 60_000;

interface Burst {
  running: boolean;
  count: number;
  /** Milliseconds per saved change, median and slowest. */
  result: { median: number; worst: number } | null;
}

/**
 * Saves changes one after another for `BURST_MS`, through the commands a sale uses: an order
 * is opened, dishes are added to it, it is cancelled, and again. Gives back how long each
 * saved change took, in milliseconds, in order of size. The orders carry a note that says
 * what they are, and the next run cancels what a run that was cut short left open.
 */
async function writeWithoutPause(
  local: LocalStore,
  pos: PosCommands,
  menuItemId: string,
  watch: { stopped: () => boolean; saved: (count: number) => void },
): Promise<number[]> {
  const took: number[] = [];
  try {
    for (const left of await local.read(q.openOrders())) {
      if (left.note === es.local.burstNote) {
        await pos.cancelOrder(left.id, { reasonCode: TEST_REASON });
      }
    }
    const until = performance.now() + BURST_MS;
    while (performance.now() < until && !watch.stopped()) {
      const order = await pos.openOrder({ channel: 'counter', note: es.local.burstNote });
      for (let line = 0; line < BURST_LINES; line += 1) {
        if (watch.stopped() || performance.now() >= until) break;
        const started = performance.now();
        await pos.addLine(order.id, { menuItemId });
        took.push(performance.now() - started);
        if (took.length % 10 === 0) watch.saved(took.length);
      }
      await pos.cancelOrder(order.id, { reasonCode: TEST_REASON });
    }
  } catch {
    // A write that fails ends the test; what was measured until then is still shown.
  }
  return took.sort((a, b) => a - b);
}

interface Props {
  database: DatabaseInfo | null;
  /** The commands, as whoever the test order is made by. Null: nobody to write as yet. */
  pos: PosCommands | null;
  menu: Menu | null;
  /** Set by the unattended check of a verification build: start the write test by itself. */
  startBurst: boolean;
}

/**
 * What the local database of this device holds and how it is kept, for the hardware checks:
 * which SQLite, how a write is flushed, what is on it, what waits to be sent, and two things
 * to try by hand. "Revisar base de datos" runs SQLite's integrity check and the app's own
 * invariants. "Prueba de escritura" saves changes without pause for ten seconds and says how
 * long each took on this device; closing the app in the middle of it and checking the
 * database afterwards is the test of a power cut.
 */
export function LocalDataPanel({ database, pos, menu, startBurst }: Props) {
  const { local, platform } = useServices();
  const pairing = usePairing();
  const sync = useSync();
  const status = useLocal(q.status());
  const counts = useLocal(q.counts());
  const outbox = useLocal(q.outbox());
  const [check, setCheck] = useState<CheckReport | 'running' | null>(null);
  const [burst, setBurst] = useState<Burst>({ running: false, count: 0, result: null });
  const stop = useRef(false);

  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

  const runCheck = async () => {
    setCheck('running');
    setCheck(await local.check());
  };

  const dish = menu?.items.find(
    (item) =>
      item.is_available !== false &&
      (item.modifier_group_ids ?? []).every(
        (id) => (menu.modifierGroups.find((group) => group.id === id)?.min_select ?? 0) === 0,
      ),
  );

  const runBurst = useCallback(async () => {
    if (pos === null || dish === undefined) return;
    stop.current = false;
    setBurst({ running: true, count: 0, result: null });
    const took = await writeWithoutPause(local, pos, dish.id, {
      stopped: () => stop.current,
      saved: (count) => {
        setBurst({ running: true, count, result: null });
      },
    });
    const median = took[Math.floor(took.length / 2)] ?? 0;
    setBurst({
      running: false,
      count: took.length,
      result: { median: Math.round(median), worst: Math.round(took.at(-1) ?? 0) },
    });
  }, [local, pos, dish]);

  const started = useRef(false);
  useEffect(() => {
    if (!startBurst || started.current || pos === null || dish === undefined) return;
    started.current = true;
    void runBurst();
  }, [startBurst, pos, dish, runBurst]);

  const device = status.data?.device ?? null;
  const skew = sync.clockSkewMs;
  const facts: [string, string][] = [
    [es.local.engine, database?.engine ?? '…'],
    [es.local.durability, database?.durability ?? '…'],
    [es.local.schema, database === null ? '…' : String(database.schemaVersion)],
    [es.local.location, status.data?.location?.name ?? es.local.never],
    [
      es.local.device,
      device === null
        ? es.local.never
        : es.local.deviceValue(device.deviceId.slice(0, 8), device.folioPrefix),
    ],
    // #141: is the device paired, and where its credential is kept on this system.
    [
      es.local.pairing,
      es.local.pairingValue(
        pairing.status === 'paired'
          ? pairing.revoked
            ? 'revoked'
            : 'paired'
          : pairing.status === 'unavailable'
            ? 'unavailable'
            : 'unpaired',
        es.local.secretStores[platform.secrets.storage],
      ),
    ],
    [
      es.local.catalog,
      counts.data
        ? es.local.catalogValue(counts.data.menuItems, counts.data.tables, counts.data.staff)
        : '…',
    ],
    [
      es.local.orders,
      counts.data ? es.local.ordersValue(counts.data.openOrders, counts.data.orders) : '…',
    ],
    [
      es.local.cash,
      counts.data ? es.local.cashValue(counts.data.shifts, counts.data.cashMovements) : '…',
    ],
    [
      es.local.pending,
      outbox.data ? es.local.pendingValue(outbox.data.count, outbox.data.refused) : '…',
    ],
    [
      es.local.synced,
      sync.lastSyncedAt === null
        ? status.data?.syncedAt
          ? formatTime(status.data.syncedAt)
          : es.local.never
        : formatTime(new Date(sync.lastSyncedAt).toISOString()),
    ],
    [
      es.local.clock,
      skew === null
        ? '…'
        : Math.abs(skew) > CLOCK_LIMIT_MS
          ? es.local.clockOff(Math.round(Math.abs(skew) / 60_000))
          : es.local.clockOk,
    ],
  ];
  if (sync.problem !== null) facts.push([es.local.problem, es.local.problems[sync.problem]]);

  return (
    <details className="diag-settings diag-local">
      <summary>{es.local.title}</summary>
      <dl className="diag-facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {sync.unmerged.length > 0 && (
        <p className="diag-warning">{es.local.unmerged(sync.unmerged.length)}</p>
      )}

      <Button disabled={database === null || check === 'running'} onClick={() => void runCheck()}>
        {check === 'running' ? es.local.checking : es.local.check}
      </Button>
      {check !== null && check !== 'running' && (
        <div className={check.ok ? 'note note-ok' : 'note note-danger'} role="status">
          {check.ok
            ? es.local.checkOk(check.orders, check.pending)
            : es.local.checkFailed(check.problems.length)}
          {!check.ok && (
            <ul>
              {check.problems.slice(0, 5).map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Button
        disabled={pos === null || dish === undefined || burst.running}
        onClick={() => void runBurst()}
      >
        {burst.running ? es.local.bursting(burst.count) : es.local.burst}
      </Button>
      {burst.result !== null && (
        <p className="note note-ok" role="status">
          {es.local.burstDone(burst.count, burst.result.median, burst.result.worst)}
        </p>
      )}
      <small className="diag-engine">
        {pos === null || dish === undefined ? es.local.notReady : es.local.burstHint}
      </small>
    </details>
  );
}
