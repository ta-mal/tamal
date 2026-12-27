import type { Shift } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { maySeeDrawerCash } from '../../../local/blindCount';
import { standingFloat } from '../../../local/shiftRules';
import { maySeeStaffToday, staffTodayText } from '../../../local/staffToday';
import { useTabletErp } from '../../../shell/tabletErp';
import { formatCentavos, S } from '../../../strings';
import { usePosContext } from '../PosContext';
import { time } from './Ledger';

const T = S.pos.cash;

/** How often a manager's "Hoy trabajan" asks the server again while Caja is open. */
export const STAFF_TODAY_EVERY_MS = 60_000;

/**
 * #1736 (proposed, recommended default "caja-con-fondo"): the line under Caja's title, who opened
 * the drawer and when. The float is one of the open drawer's figures (#1666, "conteo-ciego"):
 * with her own movements on the list below it would add up to what the drawer should hold on a
 * shift with no cash sale yet, so only who may reopen sees it (`maySeeDrawerCash`): "Fondo
 * inicial $500.00 · abrió Laura 06:05 a. m."; anyone else "Abrió Laura a las 06:05 a. m.".
 */
export function OpenedLine({
  shift,
  staffNames,
  permissions,
}: {
  shift: Shift;
  staffNames: ReadonlyMap<string, string>;
  permissions: readonly string[];
}) {
  const at = time(shift.opened_at);
  const name = staffNames.get(shift.opened_by) ?? null;
  const float = formatCentavos(standingFloat(shift));
  const text = maySeeDrawerCash(permissions, false)
    ? name === null
      ? T.openedWithFloatNoName(float, at)
      : T.openedWithFloat(float, name, at)
    : name === null
      ? T.openedAt(at)
      : T.openedBy(name, at);
  return (
    <p className="cash-sub" data-testid="cash-opened">
      {text}
    </p>
  );
}

/**
 * #1736: a manager's "Hoy trabajan: Ana, Beto, Chuy", from the server, which tells only who may
 * reopen; the tablet asks only for such a person, through the PIN session's token. Nothing while
 * it has no answer (offline, or a refusal): it is a note, never a step of the shift.
 */
export function StaffTodayRow() {
  const pos = usePosContext();
  const erp = useTabletErp();
  const allowed = pos !== null && maySeeStaffToday(pos.permissions);
  const api = erp?.api ?? null;
  const locationId = erp?.location.id ?? null;
  const [names, setNames] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!allowed || api === null || locationId === null) {
      setNames([]);
      return;
    }
    let stopped = false;
    const ask = () => {
      api.call('getStaffToday', { path: { id: locationId } }).then(
        (list) => {
          if (!stopped) setNames(list.items.map((p) => p.display_name));
        },
        () => {
          // offline or refused: no list rather than a stale one, until the next answer
          if (!stopped) setNames([]);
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
  const text = allowed ? staffTodayText(names) : null;
  if (text === null) return null;
  return (
    <p className="cash-sub cash-staff" data-testid="cash-staff-today">
      {text}
    </p>
  );
}
