import { S } from '../strings';

/**
 * #1884 (proposed, recommended default, waiter loop r63): what "¿No apareces? Actualizar" says
 * once the list is up to date: with people hidden for lack of a PIN, how many and what to do.
 */
export function refreshedText(hidden: number): string {
  return hidden > 0 ? S.lock.refreshedHidden(hidden) : S.lock.refreshed;
}
