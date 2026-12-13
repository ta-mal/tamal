import type { Device } from '@tamal/api-client';

/**
 * The manager's list of tablets (contract 5.8): what `GET /v1/devices` answers, shown as people
 * read it. An un-paired tablet stays in that answer with `revoked_at` until it is paired again;
 * the list leaves it out, since there is nothing left to do with it.
 */
export function activeTablets(devices: readonly Device[]): Device[] {
  const byName = new Intl.Collator('es-MX', { numeric: true, sensitivity: 'base' });
  return devices
    .filter((d) => d.revoked_at === null || d.revoked_at === undefined)
    .sort((a, b) => byName.compare(a.name, b.name));
}

/**
 * "Se conectó hace 3 minutos": when the server last heard from this tablet; null when it does
 * not say (the real API does not record it yet), so the list makes no claim.
 */
// TODO: #635 the real API never sets `last_seen_at`.
export function seenText(lastSeenAt: string | null | undefined, now: number): string | null {
  if (lastSeenAt === null || lastSeenAt === undefined) return null;
  const minutes = Math.floor((now - Date.parse(lastSeenAt)) / 60_000);
  const ago = (n: number, one: string, many: string) =>
    `Se conectó hace ${n} ${n === 1 ? one : many}`;
  if (minutes < 1) return 'Se conectó hace un momento';
  if (minutes < 60) return ago(minutes, 'minuto', 'minutos');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return ago(hours, 'hora', 'horas');
  return ago(Math.floor(hours / 24), 'día', 'días');
}

const DAY = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });

/** "Vinculada el 1 dic 2026". */
export function pairedOn(pairedAt: string): string {
  return `Vinculada el ${DAY.format(new Date(pairedAt)).replace('.', '')}`;
}

/** Tablets in `after` that were not in `before` (none on the first look). */
export function newlyPaired(before: readonly Device[] | null, after: readonly Device[]): Device[] {
  if (before === null) return [];
  const known = new Set(before.map((d) => d.id));
  return after.filter((d) => !known.has(d.id));
}
