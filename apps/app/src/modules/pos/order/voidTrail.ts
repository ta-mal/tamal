import { S } from '../../../strings';

/**
 * Who allowed a void, for its trail (#1216). Empty: nobody else did (the person who voided may
 * void themselves). An approver the staff list no longer names is still said, never dropped, so
 * a void with an approver never reads like one without.
 */
export function allowedName(
  authorizedBy: string | null | undefined,
  names: Readonly<Record<string, string>>,
): string {
  if (authorizedBy == null || authorizedBy === '') return '';
  return names[authorizedBy] ?? S.pos.ticket.aManager;
}

/** #2049: a void marked quick with nobody's PIN behind it reads "sin PIN (menos de 90 s)". */
export function quickVoidMark(
  gone:
    { quick?: boolean | undefined; authorized_by?: string | null | undefined } | null | undefined,
): boolean {
  return gone?.quick === true && (gone.authorized_by ?? null) === null;
}

/** The first line of a voided dish's trail: who took it off and when, and who allowed it. */
export function voidTrailLine(
  gone: (Parameters<typeof quickVoidMark>[0] & { by?: string | undefined }) | null | undefined,
  names: Readonly<Record<string, string>>,
  time: string,
): string {
  const by = names[gone?.by ?? ''] ?? '';
  return quickVoidMark(gone)
    ? S.pos.ticket.voidedByQuick(by, time)
    : S.pos.ticket.voidedBy(by, allowedName(gone?.authorized_by, names), time);
}
