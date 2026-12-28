import type { Order } from '@tamal/api-client';
import { useCallback, useRef, useState } from 'react';
import type { AddedNotice } from './AddedToast';

/**
 * The "1 × ... en el pedido, Deshacer" notice (#1174) and the saves that come to show it. A tap
 * is saved in the background, so its "added" callback can land after the waiter has already
 * pressed Deshacer (or opened a sheet on the line): that callback must not bring the notice back.
 * Every dismissal moves the generation on; a callback made under an older one is ignored (#1204).
 */
export function useAddedNotice(
  undoOne: (rowKey: string) => void,
  undoRows: (rowKeys: readonly string[]) => void,
) {
  const [added, setAdded] = useState<AddedNotice | null>(null);
  const generation = useRef(0);

  /** Sets the notice now (or none), and drops any callback still waiting for its save. */
  const set = useCallback((notice: AddedNotice | null) => {
    generation.current += 1;
    setAdded(notice);
  }, []);

  const clear = useCallback(() => {
    set(null);
  }, [set]);

  /** "Deshacer": takes off the one the face tap added (one less of a merged line). */
  const undo = useCallback(
    (rowKey: string) => {
      set(null);
      undoOne(rowKey);
    },
    [set, undoOne],
  );

  /** "Deshacer" after "Repetir" (#1241): takes off exactly the copies it made. */
  const undoRepeat = useCallback(
    (rowKeys: readonly string[]) => {
      set(null);
      undoRows(rowKeys);
    },
    [set, undoRows],
  );

  /**
   * The callback for a tap made now: it shows `notice(rowKey)` when its save lands, unless a
   * dismissal came in between. #1737: `saved` is the order as saved, when the save tells it (the
   * notice names the check the dish went on).
   */
  const later = useCallback((notice: (rowKey: string, saved?: Order) => AddedNotice) => {
    const madeUnder = generation.current;
    return (rowKey: string, saved?: Order) => {
      if (madeUnder === generation.current) setAdded(notice(rowKey, saved));
    };
  }, []);

  return { added, set, clear, undo, undoRepeat, later };
}
