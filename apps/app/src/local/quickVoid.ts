import type { Order, OrderLine } from '@tamal/api-client';
import { remainderOf } from './orderDocs';

/**
 * #2049 (proposed, recommended default "anulacion-rapida"): the waiter who sent a dish takes it
 * back with no manager's PIN for 90 seconds after Enviar, while nothing says the kitchen or bar
 * started it. The server has the last word (`tamal_pos_core.quick_void`, its windows in
 * `vectors/quick_void.json`); the tablet offers the action, pushes the send first and falls
 * back to the PIN flow when that push does not get through (offline).
 */

/** How long the tablet offers it, from the line's `sent_at` (the vectors' `ui_ms`). */
export const QUICK_VOID_UI_MS = 90_000;

const lower = (value: unknown): string => (typeof value === 'string' ? value.toLowerCase() : '');

function idsOf(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map(lower) : [];
}

/** Whether `line` may be taken back by `actorId` with no PIN at `nowMs`. */
export function canQuickVoid(
  order: Order,
  line: OrderLine,
  actorId: string,
  nowMs: number,
): boolean {
  if (line.void != null || line.sent_at == null || line.created_by !== actorId) return false;
  const since = nowMs - Date.parse(line.sent_at);
  if (!(since >= 0 && since <= QUICK_VOID_UI_MS)) return false;
  const mine = line.id.toLowerCase();
  for (const event of order.events ?? []) {
    const data = event.data as Record<string, unknown> | undefined;
    if (event.kind === 'sent') {
      if (event.by !== actorId && idsOf(data?.line_ids).includes(mine)) return false;
    } else if (
      event.kind === 'kitchen_ready' ||
      event.kind === 'served' ||
      event.kind === 'allergy_checked'
    ) {
      if (idsOf(data?.line_ids).includes(mine)) return false;
    } else if (event.kind === 'line_remade') {
      if (lower(data?.line_id) === mine) return false;
    }
  }
  // The rest a partial void left is a new line made by that void: never quick-voided again.
  return !(order.lines ?? []).some(
    (other) =>
      other.id !== line.id && other.void != null && remainderOf(order, other)?.id === line.id,
  );
}
