import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocalFloor } from '../../local/store';
import { alertReady } from '../../local/readyAlert';
import { S } from '../../strings';
import { useNow } from './floor/useNow';
import {
  EMPTY_RECEIVED,
  receivedCandidatesOf,
  receivedLine,
  stepReceived,
  type ReceivedMemory,
  type ReceivedTable,
} from './floor/receivedTable';
import { openRequest } from './openRequest';
import './receivedNotice.css';

/**
 * TM-2337 (proposed, recommended default, blind loop r173, 08 section 5.7): the tables another
 * waiter handed over to her, told on any screen until she taps the notice, and marked on their
 * tiles ("te la pasó Ana") until she opens them. Memory only. The chime and the buzz are the
 * Listo's (`alertReady`, the same switch in Mi turno).
 */

/** Who handed each order over, for the tiles; set by the one notice hook that is mounted. */
let marked: ReadonlyMap<string, string | null> = new Map();
const listeners = new Set<() => void>();

function mark(tables: readonly ReceivedTable[]): void {
  const same =
    tables.length === marked.size &&
    tables.every((each) => marked.has(each.orderId) && marked.get(each.orderId) === each.from);
  if (same) return;
  marked = new Map(tables.map((each) => [each.orderId, each.from]));
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useReceivedNotice(staffId: string, enabled: boolean) {
  const { floor } = useLocalFloor();
  const now = useNow();
  const inside = useSyncExternalStore(openRequest.subscribeInside, openRequest.inside);
  const [shown, setShown] = useState<ReceivedTable[]>([]);
  const memory = useRef<ReceivedMemory>(EMPTY_RECEIVED);
  // Null until the floor is read: the first real reading is the baseline and never tells.
  const candidates = useMemo(
    () => (enabled && floor !== null ? receivedCandidatesOf(floor, staffId) : null),
    [enabled, floor, staffId],
  );
  const nowRef = useRef(now);
  nowRef.current = now;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useEffect(() => {
    const step = stepReceived(memory.current, candidates, inside, nowRef.current);
    memory.current = step.memory;
    const key = (tables: readonly ReceivedTable[]) =>
      tables.map((t) => `${t.eventId}|${String(t.unsent)}|${t.from ?? ''}`).join(',');
    setShown((before) => (key(before) === key(step.shown) ? before : step.shown));
    mark(step.shown);
    if (step.fresh.length > 0) alertReady();
  }, [candidates, inside]);

  // Locking or leaving the POS lets go of the tiles' lines.
  useEffect(
    () => () => {
      mark([]);
    },
    [],
  );

  /** She tapped the notice: the tables are read as seen (the next reading drops them). */
  const dismiss = useCallback((tables: readonly ReceivedTable[]) => {
    const pending = new Set(memory.current.pending);
    for (const each of tables) pending.delete(each.eventId);
    memory.current = { ...memory.current, pending };
    const rest = shownRef.current.filter((each) => pending.has(each.eventId));
    setShown(rest);
    mark(rest);
  }, []);
  return { shown, dismiss };
}

interface ReceivedLineProps {
  tables: readonly ReceivedTable[];
  onSee: (tables: readonly ReceivedTable[]) => void;
}

/** The notice: stays until tapped, never a modal; the tap opens the table (or the floor). */
export function ReceivedLine({ tables, onSee }: ReceivedLineProps) {
  const text = receivedLine(tables);
  if (text === null) return null;
  return (
    <button
      type="button"
      className="pos-received-notice"
      role="status"
      data-testid="received-notice"
      onClick={() => {
        onSee(tables);
      }}
    >
      {text}
    </button>
  );
}

/** "te la pasó Ana" on a tile, until she opens the table; nothing on any other tile. */
export function ReceivedTileLine({ orders }: { orders: readonly { id: string }[] }) {
  const map = useSyncExternalStore(
    subscribe,
    () => marked,
    () => marked,
  );
  const hit = orders.find((order) => map.has(order.id));
  if (hit === undefined) return null;
  return (
    <span className="pos-table-received" data-testid="tile-received">
      {S.pos.receivedNotice.tile(map.get(hit.id) ?? null)}
    </span>
  );
}
