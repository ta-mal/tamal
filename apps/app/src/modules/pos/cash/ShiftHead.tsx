import type { Shift } from '@tamal/api-client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { maySeeDrawerCash } from '../../../local/blindCount';
import { onServerClock, serverClockKnown, serverClockMoves } from '../../../local/serverClock';
import { type CajaStamp, type ShiftDay, shiftDayOf, stampOnServer } from '../../../local/shiftDay';
import { standingCorrection, standingFloat } from '../../../local/shiftRules';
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
  day = null,
  stampOf,
  onFixFloat,
}: {
  shift: Shift;
  staffNames: ReadonlyMap<string, string>;
  permissions: readonly string[];
  /** #1770: the drawer's day; on another date than today the line names it. */
  day?: ShiftDay | null;
  /** #1776: Caja's clock (`useCajaStamps`), for the opening's time when there is no day. */
  stampOf?: (iso: string) => CajaStamp | null;
  /** TM-2258: opens "Corregir fondo"; left out where Caja offers no correction. */
  onFixFloat?: () => void;
}) {
  const name = staffNames.get(shift.opened_by) ?? null;
  // TM-2258 ("fondo-corregir"): the correction that stands, with the float as opened and who
  const fix = standingCorrection(shift);
  const standing = formatCentavos(standingFloat(shift));
  const float =
    fix === null
      ? standing
      : T.floatFixed(standing, formatCentavos(shift.opening_float), staffNames.get(fix.by) ?? null);
  const manager = maySeeDrawerCash(permissions, false);
  let text: string;
  if (day !== null && (day.calendarDays > 0 || day.daysBehind > 0)) {
    const on = T.openedOn;
    text = manager
      ? name === null
        ? on.withFloatNoName(float, day.date, day.time)
        : on.withFloat(float, name, day.date, day.time)
      : name === null
        ? on.at(day.date, day.time)
        : on.by(name, day.date, day.time);
  } else {
    // the same opening as a dated line reads (the server's clock), when the day is known; with
    // none, Caja's clock (#1776: the server's, in the location's zone when the tablet holds it)
    const at = day?.time ?? stampOf?.(shift.opened_at)?.time ?? time(shift.opened_at);
    text = manager
      ? name === null
        ? T.openedWithFloatNoName(float, at)
        : T.openedWithFloat(float, name, at)
      : name === null
        ? T.openedAt(at)
        : T.openedBy(name, at);
  }
  const link = (label: string) =>
    onFixFloat === undefined ? null : (
      <button
        type="button"
        className="btn btn-ghost"
        data-testid="cash-float-fix"
        onClick={onFixFloat}
      >
        {label}
      </button>
    );
  if (manager) {
    return (
      <p className="cash-sub" data-testid="cash-opened">
        {text}
        {onFixFloat !== undefined && ' '}
        {link(T.floatFix)}
      </p>
    );
  }
  // A cashier's count stays blind (#1666): no amount, only that it was corrected and who allowed it
  const allowedBy = fix === null ? null : (fix.authorized_by ?? fix.by);
  return (
    <>
      <p className="cash-sub" data-testid="cash-opened">
        {text}
      </p>
      {allowedBy !== null && (
        <p className="cash-sub" data-testid="cash-float-fixed">
          {T.floatFixedBlind(staffNames.get(allowedBy) ?? null)}
        </p>
      )}
      {link(T.floatFixBlind)}
    </>
  );
}

/**
 * #1770 (proposed, recommended default "caja-de-ayer", waiter loop r38): a drawer opened on an
 * earlier business day than the location's today (the corte's cutoff, on the server's clock)
 * says so above everything on Caja, with "Cerrar caja", which opens the same count as "Cerrar
 * turno". The same words for everyone: no amount, so a cashier's count stays blind.
 */
export function StaleShiftNotice({
  day,
  onClose,
  disabled,
}: {
  day: ShiftDay | null;
  onClose: () => void;
  disabled: boolean;
}) {
  if (day === null || day.daysBehind < 1) return null;
  return (
    <div className="cash-stale" role="status" data-testid="cash-stale">
      <p>{T.stale(day.calendarDays, day.date, day.time)}</p>
      <button
        type="button"
        className="btn btn-outline btn-pos"
        disabled={disabled}
        onClick={onClose}
      >
        {T.staleClose}
      </button>
    </div>
  );
}

/** How often Caja reads the day again while it stays open, so the cutoff passing shows. */
export const SHIFT_DAY_EVERY_MS = 60_000;

/**
 * #1770, #1776: Caja's "now" on the server's clock, read again every minute and as soon as the
 * pulls move the tablet onto the server's clock.
 */
export function useServerNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useSyncExternalStore(
    serverClockMoves.subscribe,
    serverClockMoves.getVersion,
    serverClockMoves.getVersion,
  );
  useEffect(() => {
    const every = window.setInterval(() => {
      setNow(Date.now());
    }, SHIFT_DAY_EVERY_MS);
    return () => {
      window.clearInterval(every);
    };
  }, []);
  return onServerClock(now);
}

/** #1770: the open drawer's day, on the server's clock, read again every minute. */
export function useShiftDay(
  shift: Pick<Shift, 'opened_at' | 'received'> | null,
  location: Parameters<typeof shiftDayOf>[1],
): ShiftDay | null {
  const serverNow = useServerNow();
  // Caja shows this tablet's own drawer: an opening the server has not received yet was stamped
  // on this tablet's clock, which `onServerClock` puts on the server's. Until an answer set that
  // clock, the server's own `received_at` must not count (ShiftHead.wiring.test.tsx).
  return shift === null
    ? null
    : shiftDayOf(shift, location, serverNow, onServerClock, serverClockKnown());
}

/**
 * #1776: how Caja writes what this tablet stamped (the ledger's rows, the opening's fallback):
 * on the server's clock, in the location's time zone, dated when not today (`stampOnServer`).
 */
export function useCajaStamps(
  location: Parameters<typeof stampOnServer>[1],
): (iso: string) => CajaStamp | null {
  const serverNow = useServerNow();
  return (iso) => stampOnServer(iso, location, serverNow, onServerClock);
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
