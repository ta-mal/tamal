import type { Device } from '@tamal/api-client';

/** What the list asks of `GET /v1/devices`: active tablets only (contract 5.8, v0.31.0, #653). */
export const ACTIVE_TABLETS = { query: { active: true } } as const;

/**
 * The manager's list of tablets (contract 5.8): what `GET /v1/devices?active=true` answers, shown
 * as people read it. An un-paired tablet stays in the unfiltered answer with `revoked_at` until it
 * is paired again; the list never asks for it, and drops one that still comes (a server that
 * ignores the filter), since there is nothing left to do with it.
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

/**
 * "Vinculada el 1 dic 2026, 15:05", in the manager's own time zone (or `timeZone`). The hour lets
 * the manager tell the pairing they made from one they did not (#947).
 */
export function pairedOn(pairedAt: string, timeZone?: string): string {
  const at = new Date(pairedAt);
  const day = new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  });
  const hour = new Intl.DateTimeFormat('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  });
  return `Vinculada el ${day.format(at).replace('.', '')}, ${hour.format(at)}`;
}

const PLATFORM_NAME: Record<Device['platform'], string> = {
  ios: 'iPad o iPhone',
  android: 'Android',
  macos: 'Mac',
  windows: 'Windows',
  web: 'Navegador',
};
const VERSION_SHOWN = 24;

/**
 * "Android · app 1.4.0": what the device said it is when it paired. The device reports it
 * itself, so it helps a manager spot a device that is not the one they meant to pair (#947),
 * never proves who it is. The version is cut so a long one cannot push the row apart.
 */
export function deviceKind(d: Pick<Device, 'platform' | 'app_version'>): string {
  // Only what a version number is made of: the server accepts any non-blank text, and invisible,
  // right-to-left or stacked-accent characters could hide or overdraw the lines around it.
  const v = d.app_version.replace(/[^0-9A-Za-z.+_-]/g, '');
  const cut = v.length > VERSION_SHOWN ? `${v.slice(0, VERSION_SHOWN - 1)}…` : v;
  return `Dice ser ${PLATFORM_NAME[d.platform]} · app ${cut === '' ? '?' : cut}`;
}

const sameName = (a: string, b: string) =>
  a.trim().localeCompare(b.trim(), 'es-MX', { sensitivity: 'base' }) === 0;

/**
 * The tablet of this location already called `name`, if any. Two "Caja 1" in one place would make
 * un-pairing a guess; "Caja 1" in Centro and in Norte is how a chain names them, and the list
 * shows the location then. The server allows both: this is the app's own rule.
 */
export function nameTaken(
  tablets: readonly Device[],
  name: string,
  locationId: string,
): Device | undefined {
  return tablets.find((t) => t.location_id === locationId && sameName(t.name, name));
}

/** The QR on screen: its id (`PairingCode.id`), which the tablet it paired carries (#653). */
export interface PendingQr {
  codeId: string;
}

/** Whether one of the tablets that just appeared is the one the QR on screen was made for. */
export function pairedFor(added: readonly Device[], pending: PendingQr | null): boolean {
  if (pending === null) return false;
  // An older server sends no ids at all: undefined is never a match.
  return added.some((t) => t.pairing_code_id != null && t.pairing_code_id === pending.codeId);
}

/**
 * The tablet the "quedó vinculada" note names when several appeared in one look (another manager
 * or another QR can pair at the same time): the QR on screen's own, else the first.
 */
export function notedTablet(
  added: readonly Device[],
  pending: PendingQr | null,
): Device | undefined {
  return added.find((t) => pairedFor([t], pending)) ?? added[0];
}

/** The list without the tablet that was just un-paired (the server said `204` or `404`). */
export function withoutTablet(tablets: readonly Device[], id: string): Device[] {
  return tablets.filter((t) => t.id !== id);
}

/** Tablets in `after` that were not in `before` (none on the first look). */
export function newlyPaired(before: readonly Device[] | null, after: readonly Device[]): Device[] {
  if (before === null) return [];
  const known = new Set(before.map((d) => d.id));
  return after.filter((d) => !known.has(d.id));
}
