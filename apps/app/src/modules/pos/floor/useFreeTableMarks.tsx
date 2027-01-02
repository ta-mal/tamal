import { hasPermission } from '@tamal/api-client';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useVoidInfo } from '../../../local/orderStore';
import type { Floor, FloorTable } from '../../../local/queries';
import { onServerClock } from '../../../local/serverClock';
import { localDb } from '../../../local/store';
import { markTable, tableRefusals } from '../../../local/tableMarks';
import { S } from '../../../strings';
import { usePosContext } from '../PosContext';
import type { OrderTarget } from '../useOrderActions';
import { FreeTableSheet } from './FreeTableSheet';
import { SeatAsk } from './SeatAsk';
import { seatAnyway, tableMark } from './tableMarkView';

const M = S.pos.floor.tableMark;
/** How long the words of a refusal stay on the floor. */
const REFUSAL_MS = 10_000;

/**
 * #1923 (proposed, "apartar-mesa"): a free table's "⋯" sheet, the question before a marked table
 * is seated, and the marks themselves, with the PIN session of the person at the screen. The
 * floor only says which tile was pressed. Seating always works: a failed mark never stops it.
 */
export function useFreeTableMarks({
  floor,
  now,
  onOrder,
}: {
  floor: Floor;
  now: number;
  onOrder: (target: OrderTarget) => void;
}): {
  node: ReactNode;
  /** Whether a free table's "⋯" has anything for this person. */
  mayMark: boolean;
  open: (floorTable: FloorTable) => void;
  /** A free table was tapped: true when it is marked and the question was asked instead. */
  ask: (floorTable: FloorTable) => boolean;
} {
  const pos = usePosContext();
  const { timeZone } = useVoidInfo();
  const session = pos?.pinSession;
  const canHold =
    session !== undefined && pos !== null && hasPermission(pos.permissions, 'pos.sell');
  const canService =
    session !== undefined && pos !== null && hasPermission(pos.permissions, 'pos.void');
  const [moreId, setMoreId] = useState<string | null>(null);
  const [askId, setAskId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const refusal = useSyncExternalStore(tableRefusals.subscribe, tableRefusals.get);

  const find = useCallback(
    (tableId: string | null): FloorTable | null =>
      tableId === null
        ? null
        : (floor.areas
            .flatMap((area) => area.tables)
            .find((each) => each.table.id === tableId && each.orders.length === 0) ?? null),
    [floor],
  );
  const more = find(moreId);
  const asked = find(askId);
  // Another tablet seated the table while its sheet was up, or the mark went: the sheet goes.
  useEffect(() => {
    if (moreId !== null && more === null) setMoreId(null);
    if (askId !== null && (asked === null || tableMark(asked.table) === null)) setAskId(null);
  }, [moreId, more, askId, asked]);
  useEffect(() => {
    if (refusal === null) return;
    const timer = window.setTimeout(() => {
      tableRefusals.say(null);
    }, REFUSAL_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [refusal]);

  const mark = useCallback(
    async (
      tableId: string,
      change: {
        kind: 'hold' | 'out_of_service';
        on: boolean;
        heldFor?: string | null;
        name?: string | null;
      },
    ): Promise<void> => {
      if (session === undefined) return;
      await markTable(await localDb(), {
        tableId,
        ...change,
        session,
        // The server's clock, as the dish marks use (never before the PIN: markTable).
        nowMs: onServerClock(Date.now()),
      });
    },
    [session],
  );
  const run = useCallback(
    (tableId: string, change: Parameters<typeof mark>[1]) => {
      setMoreId(null);
      setFailure(null);
      tableRefusals.say(null);
      mark(tableId, change).catch(() => {
        setFailure(M.failed);
      });
    },
    [mark],
  );

  const open = useCallback((each: FloorTable) => {
    setFailure(null);
    setMoreId(each.table.id);
  }, []);
  const ask = useCallback((each: FloorTable): boolean => {
    if (tableMark(each.table) === null) return false;
    setAskId(each.table.id);
    return true;
  }, []);

  const seatTarget = useMemo(
    () =>
      asked === null
        ? null
        : { orderId: null, tableId: asked.table.id, tableLabel: asked.table.label },
    [asked],
  );
  const text = failure ?? refusal;
  const node: ReactNode = (
    <>
      {text !== null && (
        <p className="pos-ticket-error" role="alert" data-testid="table-mark-error">
          <span>{text}</span>
        </p>
      )}
      {more !== null && (
        <FreeTableSheet
          floorTable={more}
          canHold={canHold}
          canService={canService}
          timeZone={timeZone ?? ''}
          nowMs={now}
          onHold={(heldFor, name) => {
            run(more.table.id, { kind: 'hold', on: true, heldFor, name });
          }}
          onClearHold={() => {
            run(more.table.id, { kind: 'hold', on: false });
          }}
          onService={(out) => {
            run(more.table.id, { kind: 'out_of_service', on: out });
          }}
          onClose={() => {
            setMoreId(null);
          }}
        />
      )}
      {asked !== null && seatTarget !== null && (
        <SeatAsk
          floorTable={asked}
          onClose={() => {
            setAskId(null);
          }}
          onSeat={() => {
            setAskId(null);
            void seatAnyway({
              table: asked.table,
              clear: () => mark(asked.table.id, { kind: 'hold', on: false }),
              open: () => {
                onOrder(seatTarget);
              },
            });
          }}
        />
      )}
    </>
  );
  return { node, mayMark: canHold || canService, open, ask };
}
