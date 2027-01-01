import type { KitchenStatus, Location } from '@tamal/api-client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { type KitchenNow, kitchenNow, nextKitchenChange } from './kitchenClose';
import { kitchenWrites, readKitchen } from './kitchenCloseDb';
import { onServerClock, serverClockMoves } from './serverClock';
import { localDb, useSyncState } from './store';

/** What a screen needs of the kitchen (#1837). */
export interface KitchenView {
  /** The mark the tablet holds (null: open). */
  doc: KitchenStatus | null;
  /** What holds now, on this tablet's estimate of the server's clock. */
  now: KitchenNow;
  /** The estimate of the server's clock the view was worked out at. */
  serverNowMs: number;
  /** The location's time zone; null until the snapshot. */
  timeZone: string | null;
}

/** Longest a view waits before it reads the clock again, whatever the mark says. */
const RECHECK_MS = 60_000;

/** The location's time zone from its saved JSON; null when it cannot be read. */
function zoneOf(json: string): string | null {
  try {
    const zone: unknown = (JSON.parse(json) as Partial<Pick<Location, 'timezone'>>).timezone;
    return typeof zone === 'string' ? zone : null;
  } catch {
    return null;
  }
}

/**
 * #1837 (proposed, "ultima-llamada"): the kitchen as this tablet holds it, read again after every
 * sync and every change made here, and worked out again as time passes: the screen re-renders at
 * the last call's closing time (and at the mark's end the next business day), so the bar turns
 * red by itself with no new pull. Never the tablet's own clock: its estimate of the server's.
 */
export function useKitchenClose(): KitchenView {
  const { changes } = useSyncState();
  const writes = useSyncExternalStore(kitchenWrites.subscribe, kitchenWrites.getCount);
  const clockMoved = useSyncExternalStore(serverClockMoves.subscribe, serverClockMoves.getVersion);
  const [held, setHeld] = useState<{ doc: KitchenStatus | null; timeZone: string | null }>({
    doc: null,
    timeZone: null,
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(async (db) => {
        const doc = await readKitchen(db);
        const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'location'`);
        return { doc, timeZone: row === undefined ? null : zoneOf(String(row.value)) };
      })
      .then(
        (read) => {
          if (!stopped) setHeld(read);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [changes, writes]);

  // Each render reads the clock afresh: the timer below (`tick`) and a move of the estimate of
  // the server's clock (`clockMoved`) render again at the right time.
  const serverNowMs = onServerClock(Date.now());
  const now = kitchenNow(held.doc, serverNowMs);
  const next = nextKitchenChange(held.doc, serverNowMs);
  useEffect(() => {
    if (next === null) return;
    const wait = Math.min(Math.max(0, next - onServerClock(Date.now())) + 50, RECHECK_MS);
    const timer = window.setTimeout(() => {
      setTick((n) => n + 1);
    }, wait);
    return () => {
      window.clearTimeout(timer);
    };
  }, [next, tick, clockMoved]);
  return { doc: held.doc, now, serverNowMs, timeZone: held.timeZone };
}
