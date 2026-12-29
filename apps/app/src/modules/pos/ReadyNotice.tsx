import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocalFloor } from '../../local/store';
import { alertReady, primeSound } from '../../local/readyAlert';
import { S } from '../../strings';
import { useNow } from './floor/useNow';
import {
  EMPTY_MEMORY,
  noticeLine,
  openedTable,
  type NoticeMemory,
  readyTablesOf,
  type ReadyTable,
  stepNotice,
} from './floor/readyNotice';
import { openRequest } from './openRequest';
import './readyNotice.css';

/**
 * TM-2108 (proposed, recommended default, waiter loop r117): the waiter's own tables with a dish
 * marked Listo and not served, with the chime and buzz for each new arrival, and what clears them
 * once she opens the table. Mounted by the app's frame, so it reads on every screen.
 */
export function useReadyNotice(staffId: string, enabled: boolean) {
  const { floor } = useLocalFloor();
  const now = useNow();
  const inside = useSyncExternalStore(openRequest.subscribeInside, openRequest.inside);
  const [shown, setShown] = useState<ReadyTable[]>([]);
  const memory = useRef<NoticeMemory>(EMPTY_MEMORY);
  const kitchen = floor?.kitchen;
  const ready = useMemo(
    () => (enabled && floor !== null ? readyTablesOf(floor, staffId, now, { kitchen }) : []),
    [enabled, floor, staffId, now, kitchen],
  );
  const readyRef = useRef(ready);
  readyRef.current = ready;

  useEffect(() => {
    // The table she is inside needs no line: she is looking at it.
    for (const table of ready) {
      if (table.tableId === inside) memory.current = openedTable(memory.current, table);
    }
    const step = stepNotice(memory.current, ready);
    memory.current = step.memory;
    const keys = (tables: readonly ReadyTable[]) =>
      tables.map((t) => `${t.tableId}|${t.mark}`).join(',');
    setShown((before) => (keys(before) === keys(step.shown) ? before : step.shown));
    if (step.fresh.length > 0) alertReady();
  }, [ready, inside]);

  // The first tap of the session wakes the sound (a page may play only after a tap).
  useEffect(() => {
    if (!enabled) return;
    document.addEventListener('pointerdown', primeSound, { once: true });
    return () => {
      document.removeEventListener('pointerdown', primeSound);
    };
  }, [enabled]);

  /** She opened these tables (or is looking at the floor): the line lets go of them. */
  const dismiss = useCallback((tables: readonly ReadyTable[]) => {
    for (const table of tables) memory.current = openedTable(memory.current, table);
    const step = stepNotice(memory.current, readyRef.current);
    memory.current = step.memory;
    setShown(step.shown);
  }, []);
  /** `anyReady`: a dish of hers is ready and not served, whether or not she has seen the line. */
  return { shown, dismiss, anyReady: ready.length > 0 };
}

interface ReadyLineProps {
  tables: readonly ReadyTable[];
  onSee: (tables: readonly ReadyTable[]) => void;
}

/** The quiet line: no modal, takes no focus, only its own button takes taps. */
export function ReadyLine({ tables, onSee }: ReadyLineProps) {
  const text = noticeLine(tables);
  if (text === null) return null;
  return (
    <div className="pos-ready-notice" role="status" data-testid="ready-notice">
      <p>{text}</p>
      <button
        type="button"
        className="pos-chip"
        data-testid="ready-notice-action"
        onClick={() => {
          onSee(tables);
        }}
      >
        {tables.length === 1 ? S.pos.readyNotice.seeTable : S.pos.readyNotice.seeTables}
      </button>
    </div>
  );
}
