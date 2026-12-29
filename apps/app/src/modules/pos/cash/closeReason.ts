import type { DenominationCount } from '@tamal/api-client';
import { countedCash } from '@tamal/money';
import { S } from '../../../strings';

const T = S.pos.cash;

/**
 * #1998 (proposed, recommended default "falta-motivo"): the rules of the reason step that comes
 * before a close whose count differs from what the drawer should hold. The sheet is
 * `ReasonStep.tsx`; only the locked count below touches the tablet's storage.
 */

/** A difference above this, short or over (centavos), cannot be closed without a reason. */
export const REASON_REQUIRED_OVER = 10000;

export type ReasonChip = 'change' | 'unrecorded' | 'other';

export const REASON_CHIPS: readonly { id: ReasonChip; label: string }[] = [
  { id: 'change', label: T.reasonChipChange },
  { id: 'unrecorded', label: T.reasonChipUnrecorded },
  { id: 'other', label: T.reasonChipOther },
];

/** What the cashier picked and typed on the step. */
export interface ReasonChoice {
  chip: ReasonChip | null;
  text: string;
}

/** Counted minus what the drawer should hold (the sum `commands.close` uses); null: no sum. */
export function closeDifference(
  counted: readonly DenominationCount[],
  expected: number | null,
): number | null {
  return expected === null ? null : countedCash(counted) - expected;
}

/** Close at once (an exact count, or no sum to compare), or stop and ask why. */
export function planClose(
  counted: readonly DenominationCount[],
  expected: number | null,
): { kind: 'close' } | { kind: 'ask'; difference: number } {
  const difference = closeDifference(counted, expected);
  return difference === null || difference === 0 ? { kind: 'close' } : { kind: 'ask', difference };
}

/** What is still missing before the button works: a chip, or the text "Otro" needs; else null. */
export function reasonProblem(difference: number, choice: ReasonChoice): 'chip' | 'text' | null {
  if (choice.chip === 'other') return choice.text.trim() === '' ? 'text' : null;
  return choice.chip === null && Math.abs(difference) > REASON_REQUIRED_OVER ? 'chip' : null;
}

/** The note the close sends: the chip's words, then " · " and the text; null when neither. */
export function composeNote(choice: ReasonChoice): string | null {
  const text = choice.text.trim();
  const label = REASON_CHIPS.find((c) => c.id === choice.chip && c.id !== 'other')?.label;
  if (label === undefined) return text === '' ? null : text;
  return text === '' ? label : `${label} · ${text}`;
}

/**
 * The counts of the shifts whose reason step is open, by shift id. Once the figures were shown the
 * count is no longer blind, so it cannot be edited: closing the sheet and tapping "Cerrar turno"
 * again comes back to the same step with the same count. Kept on the tablet (`localStorage`), so a
 * reload of the app comes back to it too, and in memory when storage refuses. Cleared after a
 * successful close.
 */
const locked = new Map<string, readonly DenominationCount[]>();
const keyOf = (shiftId: string) => `tamal.closeLock.${shiftId}`;

/** A count as the close takes it: rows of whole numbers in range (`countedCash` throws if not). */
function asCount(value: unknown): DenominationCount[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('not a count');
  const rows = value.map((row: unknown) => {
    const { denomination, count } = (row ?? {}) as Record<string, unknown>;
    if (typeof denomination !== 'number' || typeof count !== 'number') {
      throw new Error('not a count');
    }
    return { denomination, count } as DenominationCount;
  });
  countedCash(rows);
  return rows;
}

function stored(shiftId: string): readonly DenominationCount[] | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(keyOf(shiftId));
  } catch {
    return null; // storage refused: nothing was kept there
  }
  if (raw === null) return null;
  try {
    return asCount(JSON.parse(raw));
  } catch {
    // Not a count (edited, or an older shape): dropped, or the shift could never close here.
    clearLockedCount(shiftId);
    return null;
  }
}

export const lockCount = (shiftId: string, counted: readonly DenominationCount[]): void => {
  locked.set(shiftId, counted);
  try {
    window.localStorage.setItem(keyOf(shiftId), JSON.stringify(counted));
  } catch {
    // Storage refused: the lock lasts while the app stays open.
  }
};
export const lockedCount = (shiftId: string): readonly DenominationCount[] | null =>
  locked.get(shiftId) ?? stored(shiftId);
export const clearLockedCount = (shiftId: string): void => {
  locked.delete(shiftId);
  try {
    window.localStorage.removeItem(keyOf(shiftId));
  } catch {
    // Storage refused: nothing was kept there.
  }
};
