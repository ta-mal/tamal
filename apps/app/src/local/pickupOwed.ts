import { browserKeyValue, type KeyValue } from '../print/config';

/**
 * #1649: the `sent` events this tablet made while the order was held, whose kitchen ticket has
 * not come out yet. Kept in the tablet's own storage so a reload never prints one twice (an
 * event leaves the list before it is printed) and never forgets one that was not printed yet.
 */
const KEY = 'tamal.pickup.owed';

export function readOwed(store: KeyValue = browserKeyValue()): Set<string> {
  try {
    const parsed: unknown = JSON.parse(store.get(KEY) ?? '[]');
    return new Set(
      Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [],
    );
  } catch {
    return new Set();
  }
}

function write(owed: ReadonlySet<string>, store: KeyValue): void {
  store.set(KEY, JSON.stringify([...owed]));
}

/** A send made while the order was held: its ticket is owed to the kitchen at fire time. */
export function addOwed(eventIds: readonly string[], store: KeyValue = browserKeyValue()): void {
  if (eventIds.length === 0) return;
  write(new Set([...readOwed(store), ...eventIds]), store);
}

/** Taken off the list before its ticket is printed, so a crash or reload never prints it twice. */
export function removeOwed(eventId: string, store: KeyValue = browserKeyValue()): void {
  const owed = readOwed(store);
  if (owed.delete(eventId)) write(owed, store);
}
