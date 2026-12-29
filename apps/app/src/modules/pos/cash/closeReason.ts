import type { DenominationCount } from '@tamal/api-client';
import { countedCash } from '@tamal/money';
import { S } from '../../../strings';

const T = S.pos.cash;

/**
 * #1998 (proposed, recommended default "falta-motivo"): the rules of the reason step that comes
 * before a close whose count differs from what the drawer should hold. Pure: the sheet is
 * `CloseReason.tsx`.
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
 * again comes back to the same step with the same count. Cleared after a successful close.
 */
const locked = new Map<string, readonly DenominationCount[]>();

export const lockCount = (shiftId: string, counted: readonly DenominationCount[]): void => {
  locked.set(shiftId, counted);
};
export const lockedCount = (shiftId: string): readonly DenominationCount[] | null =>
  locked.get(shiftId) ?? null;
export const clearLockedCount = (shiftId: string): void => {
  locked.delete(shiftId);
};
