import type { Order } from '@tamal/api-client';

/**
 * TM-2156 (proposed, recommended default, waiter loop r132): a table note saved or changed after
 * "Enviar" shows on the open ticket as "Nota nueva" until the cook taps it or marks the ticket
 * "Listo". The note has its own clock (`changed_at.note`, contract section 5.1): it is new for a
 * ticket when that clock is later than the ticket's `sent` event. Whether the cook saw it is
 * local to the Cocina device: no fact, no contract change.
 */

/** When the table note last changed, if that was after the ticket was sent; else null. */
export function lateNoteAt(
  order: Pick<Order, 'note' | 'changed_at'>,
  sentAt: string,
): string | null {
  if ((order.note?.trim() ?? '') === '') return null;
  const changed = order.changed_at?.note;
  if (changed == null) return null;
  const when = Date.parse(changed);
  return Number.isNaN(when) || when <= Date.parse(sentAt) ? null : changed;
}

/** What this device's cook saw: ticket key -> the note instant they tapped. */
export type NoteSeen = Readonly<Record<string, string>>;

export const NOTE_SEEN_KEY = 'tamal.kitchen.noteSeen';

/** The ticket shows an unseen new note. */
export function unseenNote(
  ticket: { key: string; noteNewAt: string | null },
  seen: NoteSeen,
): boolean {
  return ticket.noteNewAt !== null && seen[ticket.key] !== ticket.noteNewAt;
}

/** `seen` after the cook tapped the ticket's note (or marked it Listo). */
export function seenAfterTap(
  seen: NoteSeen,
  ticket: { key: string; noteNewAt: string | null },
): NoteSeen {
  return ticket.noteNewAt === null ? seen : { ...seen, [ticket.key]: ticket.noteNewAt };
}

/**
 * Drops the entries whose note is older than the kitchen window (`hours`): their tickets are
 * gone for good. A ticket marked "Listo" is not gone (it comes back with "Deshacer" or "Volver a
 * cocina"), so its entry stays and the note it already read does not show as new again.
 */
export function withoutOld(seen: NoteSeen, nowMs: number, hours: number): NoteSeen {
  const since = nowMs - hours * 3600_000;
  const all = Object.entries(seen);
  const kept = all.filter(([, instant]) => Date.parse(instant) >= since);
  return kept.length === all.length ? seen : Object.fromEntries(kept);
}

/** Reads the saved map; anything odd reads as nothing seen. */
export function noteSeenIn(raw: string | null): NoteSeen {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}
