import { useEffect, useState } from 'react';
import { maySeeStaffToday } from '../../../local/staffToday';
import { usePosContext } from '../PosContext';
import { useTabletErp } from '../../../shell/tabletErp';
import { STAFF_TODAY_EVERY_MS } from '../cash/ShiftHead';
import type { WorkingWaiter } from './waiterWaits';

/**
 * TM-1948 ("todos-en-tira", waiter loop r81): the waiters who signed in today, from the same
 * server list as Caja's "Hoy trabajan" (`getStaffToday`), so a manager's strip also shows a new
 * waiter who holds no table yet. Nothing while it has no answer (offline, or a refusal): the
 * strip then lists waiters with tables only, as before.
 */
export function useWorkingWaiters(enabled: boolean): readonly WorkingWaiter[] {
  const pos = usePosContext();
  const erp = useTabletErp();
  const allowed = enabled && pos !== null && maySeeStaffToday(pos.permissions);
  const api = erp?.api ?? null;
  const locationId = erp?.location.id ?? null;
  const [waiters, setWaiters] = useState<readonly WorkingWaiter[]>([]);
  useEffect(() => {
    if (!allowed || api === null || locationId === null) {
      setWaiters([]);
      return;
    }
    let stopped = false;
    const ask = () => {
      api.call('getStaffToday', { path: { id: locationId } }).then(
        (list) => {
          if (stopped) return;
          setWaiters(
            list.items
              .filter((person) => person.role === 'waiter')
              .map((person) => ({ id: person.staff_id, name: person.display_name })),
          );
        },
        () => {
          // offline or refused: no idle chips rather than stale ones, until the next answer
          if (!stopped) setWaiters([]);
        },
      );
    };
    ask();
    const every = window.setInterval(ask, STAFF_TODAY_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(every);
    };
  }, [allowed, api, locationId]);
  return waiters;
}
