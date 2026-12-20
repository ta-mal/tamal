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
