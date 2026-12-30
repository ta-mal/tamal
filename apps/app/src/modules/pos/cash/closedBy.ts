import type { ShiftReport } from '@tamal/api-client';
import { formatClock, type TicketContext } from '@tamal/tickets';
import { S } from '../../../strings';

/**
 * #1970 (proposed, waiter loop r90 nit): who closed the shift and when, for the corte's top card
 * ("Cerró Marisol a las 19:06"), from the shift's own close (`close.by`, `close.at`). A person the
 * tablet cannot name says "?"; a shift with no close says nothing.
 */
export function closedByOf(report: ShiftReport, context: TicketContext): string | null {
  const close = report.shift.close;
  if (close == null) return null;
  const name = Object.hasOwn(context.staff, close.by) ? (context.staff[close.by] ?? '?') : '?';
  return S.pos.cash.closedBy(name, formatClock(close.at, context.location.timezone));
}
