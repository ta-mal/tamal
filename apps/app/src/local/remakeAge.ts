import type { Order, OrderEvent } from '@tamal/api-client';
import { waitingSince } from './pickupView';
import type { Replacements } from './remakeReplaces';

/**
 * #1896 (proposed, recommended default, waiter loop r67): the instant a REHACER counts from. One
 * that replaces an open ticket keeps the age of what it replaces (the dish's first `sent`, or, in
 * a chain of remakes, the first REHACER's own origin), so the guest's real wait shows and it sorts
 * where the original did. One of its own (after "Listo" or served) counts from its Rehacer. An
 * origin later than the Rehacer (a device clock behind) is ignored.
 */
export function replacedAgeOf(order: Order, replaced: Replacements): (event: OrderEvent) => string {
  const targetOf = new Map<string, string>();
  for (const [target, remakes] of replaced.by) {
    for (const remake of remakes) targetOf.set(remake.id, target);
  }
  const firstSent = new Map<string, string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'sent' || !Array.isArray(event.data?.line_ids)) continue;
    for (const lineId of event.data.line_ids) {
      const known = firstSent.get(String(lineId));
      if (known === undefined || event.at < known) firstSent.set(String(lineId), event.at);
    }
  }
  const remakeAt = new Map(
    (order.events ?? []).filter((e) => e.kind === 'line_remade').map((e) => [e.id, e.at] as const),
  );
  const originOf = (id: string, seen: Set<string>): string | null => {
    const target = targetOf.get(id);
    if (target === undefined || seen.has(id)) return null;
    seen.add(id);
    if (replaced.firstTickets.has(target)) return firstSent.get(target) ?? null;
    return originOf(target, seen) ?? remakeAt.get(target) ?? null;
  };
  return (event) => {
    const origin = originOf(event.id, new Set());
    if (origin === null || Date.parse(origin) > Date.parse(event.at)) return event.at;
    return waitingSince(order, origin);
  };
}
