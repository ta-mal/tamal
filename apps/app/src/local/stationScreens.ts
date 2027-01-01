import type { Station, StationScreen } from '@tamal/api-client';
import { useSyncExternalStore } from 'react';
import { onServerClock, serverClockKnown } from './serverClock';

/**
 * TM-2116 (proposed, recommended default "recibe-en-pantalla", waiter loop r119): a station that
 * reads its tickets on the Cocina screen ("Recibe en pantalla", `Station.receives_on_screen`).
 *
 * The device that shows the Cocina screen names its station on every pull (`screen_station_id`,
 * `shownStation`); the server keeps its own clock of that pull and every pull answers it
 * (`station_screens`, kept here by `noteScreens`). A send with no printer here counts as reached
 * (`screenReaches`) only when the setting is on, the tablet is online and a screen was seen less
 * than 2 minutes ago on the server's clock; otherwise the waiter keeps #1130's warning. The same
 * rule as the server's `tamal_pos_core.station_screen`, read from the shared vectors
 * (`packages/pos-core/tests/vectors/station_screen.json`). A store outside React, like the
 * server clock: nothing is saved, so after a restart the tablet waits for its first pull.
 */

export const SCREEN_FRESH_MS = 120_000;

let shown: string | null = null;
let seen = new Map<string, number>();
let version = 0;
const listeners = new Set<() => void>();

function tell(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** The station whose Cocina screen this device shows now (null: none), for the next pull. */
export function showStation(stationId: string | null): void {
  shown = stationId;
}

export function shownStation(): string | null {
  return shown;
}

/** The stations live at `serverMs`, as a key that changes only when that set does. */
function liveKey(map: ReadonlyMap<string, number>, serverMs: number): string {
  return [...map]
    .filter(([, at]) => serverMs - at < SCREEN_FRESH_MS)
    .map(([id]) => id)
    .sort()
    .join(',');
}
let live = '';

/**
 * The stations the server says it was answered by, from a pull's `station_screens` and its
 * `server_time`. Screens are told only when the set of screens seen less than 2 minutes before
 * that time changed (a screen that stopped pulling drops out at the next pull), not at every
 * pull of a screen that keeps pulling.
 */
export function noteScreens(list: readonly StationScreen[] | undefined, serverTime: string): void {
  const next = new Map<string, number>();
  for (const each of list ?? []) {
    const at = Date.parse(each.seen_at);
    if (!Number.isNaN(at)) next.set(each.station_id, at);
  }
  seen = next;
  const serverMs = Date.parse(serverTime);
  const key = Number.isNaN(serverMs) ? live : liveKey(next, serverMs);
  if (key === live) return;
  live = key;
  tell();
}

/** Forgets every screen the server told: the tablet was un-paired or its sync started again. */
export function resetScreens(): void {
  seen = new Map();
  if (live === '') return;
  live = '';
  tell();
}

/** The shared rule (vectors): reached on the screen, or #1130's warning. */
export function screenRule(input: {
  on: boolean;
  seenAtMs: number | null;
  nowMs: number;
  online: boolean;
}): boolean {
  if (!input.on || !input.online || input.seenAtMs === null) return false;
  return input.nowMs - input.seenAtMs < SCREEN_FRESH_MS;
}

/**
 * Whether a send with no printer here to `station` counts as reached on its Cocina screen now.
 * Until a pull told the server's clock, the tablet's own is not compared with the server's.
 */
export function screenReaches(
  station: Pick<Station, 'id' | 'receives_on_screen'> | undefined,
  online: boolean,
  tabletNowMs: number = Date.now(),
): boolean {
  if (station === undefined || !serverClockKnown()) return false;
  return screenRule({
    on: station.receives_on_screen === true,
    seenAtMs: seen.get(station.id) ?? null,
    nowMs: onServerClock(tabletNowMs),
    online,
  });
}

const store = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getVersion: (): number => version,
};

/** Hears every change of the live screens; for tests. Returns the stop. */
export const subscribeForTest = store.subscribe;

/** For screens: a number that changes whenever a pull changed which screens are live. */
export function useScreensVersion(): number {
  return useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
}
