import { formatClock } from '@tamal/tickets';

/**
 * The hour and minute of an instant in the location's time zone, as the printed ticket reads it.
 * A tablet that does not know the zone yet (no snapshot) uses its own.
 */
export function clockOf(
  instant: string | null | undefined,
  timeZone: string | null = null,
): string {
  if (instant == null) return '';
  return formatClock(instant, timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
}
