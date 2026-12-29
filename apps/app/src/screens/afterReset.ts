import type { PickerRefreshResult } from '../device/pickerRefresh';
import { S } from '../strings';

/**
 * #1990: what the lock screen does once a manager saved a person's new PIN and the tablet asked
 * for its list again. Only a list that arrived holds the new PIN, so only then is the person picked
 * (their pad checks the new PIN); otherwise no pad opens, since the old PIN would still check, and
 * the screen says the PIN was saved and how to bring the list.
 */
export function afterReset(
  got: PickerRefreshResult,
  personId: string,
  name: string,
): { pick: string | null; note: string } {
  return got === 'ok'
    ? { pick: personId, note: S.lock.resetDone(name) }
    : { pick: null, note: S.lock.resetDoneStale(name) };
}
