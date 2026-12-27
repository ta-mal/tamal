import { browserKeyValue, type KeyValue } from '../print/config';
import { uuidv7 } from './orderDocs';

/**
 * #1762: the "Lista para servir" taps still in their 5 s "Deshacer" (#1543), written down in the
 * tablet's own storage at the tap, before the chip goes, so a tablet that closes, reloads or dies
 * within those seconds still saves them when it opens again. `served` is set once and has no fact
 * that undoes it, so the mark itself waits out the "Deshacer"; only the record of the tap is kept
 * here. Each order's mark carries its event id from the tap: saving it twice adds one event.
 */
const KEY = 'tamal.serve.held';

/** This page load: a tap of another one (before a reload or a crash) is no floor's any more. */
export const PAGE = uuidv7();

export interface HeldTarget {
  orderId: string;
  lineIds: string[];
  remakeIds?: string[] | undefined;
  /** The `served` event's id, made at the tap. */
  eventId: string;
}

export interface HeldServe {
  id: string;
  page: string;
  /** Who tapped: the mark is saved in their name. */
  by: string;
  tappedAt: number;
  targets: HeldTarget[];
}

const strings = (raw: unknown): raw is string[] =>
  Array.isArray(raw) && raw.every((x) => typeof x === 'string');

function isTarget(raw: unknown): raw is HeldTarget {
  if (typeof raw !== 'object' || raw === null) return false;
  const t = raw as Record<string, unknown>;
  return (
    typeof t.orderId === 'string' &&
    typeof t.eventId === 'string' &&
    strings(t.lineIds) &&
    (t.remakeIds === undefined || strings(t.remakeIds))
  );
}

function isHeld(raw: unknown): raw is HeldServe {
  if (typeof raw !== 'object' || raw === null) return false;
  const h = raw as Record<string, unknown>;
  return (
    typeof h.id === 'string' &&
    typeof h.page === 'string' &&
    typeof h.by === 'string' &&
    typeof h.tappedAt === 'number' &&
    Number.isFinite(h.tappedAt) &&
    Array.isArray(h.targets) &&
    h.targets.every(isTarget)
  );
}

export function readHeldServes(store: KeyValue = browserKeyValue()): HeldServe[] {
  try {
    const parsed: unknown = JSON.parse(store.get(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isHeld) : [];
  } catch {
    return [];
  }
}

export function putHeldServe(mark: HeldServe, store: KeyValue = browserKeyValue()): void {
  store.set(KEY, JSON.stringify([...readHeldServes(store).filter((h) => h.id !== mark.id), mark]));
}

export function dropHeldServe(id: string, store: KeyValue = browserKeyValue()): void {
  const all = readHeldServes(store);
  const rest = all.filter((h) => h.id !== id);
  if (rest.length !== all.length) store.set(KEY, JSON.stringify(rest));
}

/** The taps a closed page left: saved once, when the tablet opens again. */
export function leftByClosedPages(store: KeyValue = browserKeyValue()): HeldServe[] {
  return readHeldServes(store).filter((h) => h.page !== PAGE);
}
