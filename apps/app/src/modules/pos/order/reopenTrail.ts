import type { Order } from '@tamal/api-client';
import { S } from '../../../strings';
import { UNDO_CHARGE_REASON as UNDO_REASON } from '../../../local/undoCharge';

/**
 * A reason code as a waiter may read it (#1319): an internal code such as `undo_charge` never
 * reaches the screen. A code that looks like one (snake_case) reads "Otro motivo"; free words
 * a manager typed stay as they are.
 */
export function readableReason(code: string): string {
  return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(code) ? S.pos.reversePayment.otherReason : code;
}

/** The latest reopening of a check, as the words the band under the header shows (#174). */
export interface ReopenTrail {
  /** Who asked, or null when this tablet does not know the name. */
  by: string | null;
  /** The manager who typed their PIN, or null when unknown. */
  allowedBy: string | null;
  /** The time of day, as a waiter reads it ("14:05"). */
  time: string;
  /** The label of the reason, or the code itself when it is not one of ours. */
  reason: string | null;
  note: string | null;
}

/**
 * Who reopened the check, who allowed it, when and why: the latest `reopened` event (a check can
 * be reopened more than once). Null when the order has no such event, e.g. a reopen another
 * device made that has not arrived yet.
 */
export function latestReopenTrail(
  order: Order,
  names: Readonly<Record<string, string>>,
): ReopenTrail | null {
  let latest: NonNullable<Order['events']>[number] | null = null;
  for (const event of order.events ?? []) {
    if (event.kind !== 'reopened') continue;
    const t = Date.parse(event.at);
    if (Number.isNaN(t)) continue;
    if (latest === null || t >= Date.parse(latest.at)) latest = event;
  }
  if (latest === null) return null;
  const labels = new Map(S.pos.reopenSheet.reasons.map((r) => [r.code, r.label]));
  labels.set(UNDO_REASON, S.pos.reversePayment.undoneReason);
  const code = latest.reason_code ?? null;
  const when = new Date(latest.at);
  return {
    by: latest.by ? (names[latest.by] ?? null) : null,
    allowedBy: latest.authorized_by ? (names[latest.authorized_by] ?? null) : null,
    time: Number.isNaN(when.getTime())
      ? ''
      : when.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false }),
    reason: code === null ? null : (labels.get(code) ?? readableReason(code)),
    note: latest.note ?? null,
  };
}

/** The pieces of the trail in Spanish, in order: who and when, who allowed it, why, the note. */
export function reopenTrailParts(trail: ReopenTrail): string[] {
  const T = S.pos.reopen;
  const parts = [T.trailWho(trail.by, trail.time)];
  if (trail.allowedBy !== null) parts.push(T.trailAllowed(trail.allowedBy));
  if (trail.reason !== null) parts.push(T.trailReason(trail.reason));
  if (trail.note !== null && trail.note !== '') parts.push(trail.note);
  return parts;
}

/** One line of the trail in Spanish: "Reabierta por Ana a las 14:05 · Autorizó Luis · Motivo: …". */
export function reopenTrailLine(trail: ReopenTrail): string {
  return reopenTrailParts(trail).join(' · ');
}
