/**
 * Cash shifts and cash movements: what a device may do to them, as pure functions, like
 * `orders.ts`. A shift is opened once and closed once (the earliest close stands); a cash
 * movement is written once and never changed: a mistake is a new `correction` that points at
 * it (contract section 5.1, rules 6 and 7).
 */
import {
  type CashMovement,
  type CashMovementKind,
  type Centavos,
  type DenominationCount,
  type Location,
  type PaymentMethod,
  type Shift,
} from '@tamal/api-client';
import { cashDifference, countedCash, expectedCash, sumCentavos } from '@tamal/money';
import { businessDate } from './businessDate';
import { PosError } from './errors';
import { instantOf, laterOf } from './instant';
import type { Actor, Authorization } from './orders';
import { uuidv7 } from './uuid';

const CODE = /^[a-z0-9_]{1,60}$/;
const ZERO = 0 as Centavos;

function noteOrNull(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (text.length > 500) throw new PosError('invalid', 'the note is longer than 500 characters');
  return text === '' ? null : text;
}

function reasonCode(value: string): string {
  if (!CODE.test(value)) throw new PosError('invalid', `not a reason code: ${value}`);
  return value;
}

function msOf(actor: Actor): number {
  return typeof actor.now === 'number' ? actor.now : actor.now.getTime();
}

// Shifts ---------------------------------------------------------------------------------------

export interface OpenShift {
  location: Pick<Location, 'id' | 'timezone' | 'business_day_cutoff'>;
  /** The cash the drawer starts with. */
  openingFloat: Centavos;
}

export function openShift(input: OpenShift, actor: Actor): Shift {
  const ms = msOf(actor);
  const at = instantOf(ms);
  if (!Number.isSafeInteger(input.openingFloat) || input.openingFloat < 0) {
    throw new PosError('invalid', 'the opening float is a whole number of centavos, 0 or more');
  }
  return {
    id: uuidv7(ms),
    location_id: input.location.id,
    device_id: actor.deviceId,
    business_date: businessDate(at, input.location.timezone, input.location.business_day_cutoff),
    opened_at: at,
    opened_by: actor.by,
    opening_float: input.openingFloat,
    status: 'open',
    close: null,
    updated_at: at,
    flags: [],
  };
}

/** One payment of an order, as far as a drawer cares. */
export interface ShiftPayment {
  method: PaymentMethod;
  amount: Centavos;
  tip: Centavos;
  reversed: boolean;
}

/** The cash of a shift (money rule 14), from what the device holds. */
export interface ShiftCash {
  openingFloat: Centavos;
  /** amount + tip of every live cash payment of the shift. */
  cashPayments: Centavos;
  cashIn: Centavos;
  cashOut: Centavos;
  withdrawals: Centavos;
  /** The signed effect of the corrections. */
  corrections: Centavos;
  /** What should be in the drawer. */
  expected: Centavos;
}

function sumOfKind(movements: readonly CashMovement[], kind: CashMovementKind): Centavos {
  return sumCentavos(movements.filter((each) => each.kind === kind).map((each) => each.amount));
}

export function shiftCash(
  shift: Pick<Shift, 'opening_float'>,
  payments: readonly ShiftPayment[],
  movements: readonly CashMovement[],
): ShiftCash {
  const cash = payments.filter((each) => each.method === 'cash' && !each.reversed);
  const parts = {
    openingFloat: shift.opening_float,
    cashPayments: sumCentavos(cash.flatMap((each) => [each.amount, each.tip])),
    cashIn: sumOfKind(movements, 'cash_in'),
    cashOut: sumOfKind(movements, 'cash_out'),
    withdrawals: sumOfKind(movements, 'withdrawal'),
    corrections: sumOfKind(movements, 'correction'),
  };
  return { ...parts, expected: expectedCash(parts) };
}

export interface CloseShift {
  /** What the cashier counted, by denomination. Its sum is the counted cash. */
  counted?: readonly DenominationCount[];
  /** Or the counted cash as one amount, when it was not counted by denomination. */
  countedCash?: Centavos;
  /** What should be in the drawer, as the device computes it (`shiftCash(...).expected`). */
  expectedCash: Centavos;
  note?: string | null;
}

/** The count at the end of a shift ("corte de caja"). Set once. */
export function closeShift(shift: Shift, input: CloseShift, actor: Actor): Shift {
  if (shift.close != null || shift.status !== 'open') {
    throw new PosError('shift_closed', 'the shift is already closed');
  }
  const at = instantOf(msOf(actor));
  const counted = input.counted ?? [];
  if (input.counted === undefined && input.countedCash === undefined) {
    throw new PosError('invalid', 'closing a shift needs what was counted');
  }
  const total = input.counted === undefined ? (input.countedCash ?? ZERO) : countedCash(counted);
  return {
    ...shift,
    status: 'closed',
    close: {
      at,
      by: actor.by,
      counted: counted.map((each) => ({ denomination: each.denomination, count: each.count })),
      counted_cash: total,
      expected_cash: input.expectedCash,
      difference: cashDifference(total, input.expectedCash),
      note: noteOrNull(input.note),
    },
    updated_at: laterOf(at, shift.updated_at),
  };
}

// Cash movements -------------------------------------------------------------------------------

export interface CashMovementInput extends Authorization {
  /** The open shift it belongs to. The local store fills it in. */
  shiftId: string;
  kind: Exclude<CashMovementKind, 'correction'>;
  /** Above 0. */
  amount: Centavos;
  reasonCode: string;
  note?: string | null;
  /** Makes a cash-out an expense. */
  expenseCategoryId?: string | null;
}

export function cashMovement(input: CashMovementInput, actor: Actor): CashMovement {
  const ms = msOf(actor);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new PosError('invalid', 'the amount is a whole number of centavos above 0');
  }
  return {
    id: uuidv7(ms),
    shift_id: input.shiftId,
    kind: input.kind,
    amount: input.amount,
    reason_code: reasonCode(input.reasonCode),
    note: noteOrNull(input.note),
    expense_category_id: input.expenseCategoryId ?? null,
    corrects_id: null,
    created_at: instantOf(ms),
    created_by: actor.by,
    authorized_by: input.authorizedBy ?? null,
    // The proof that the PIN of `authorized_by` was typed (contract section 5.7). The
    // caller that asks for the PIN writes it; until it does, the server flags the act.
    authorization_proof: null,
    device_id: actor.deviceId,
    flags: [],
  };
}

export interface CorrectionInput extends Authorization {
  /** Its signed effect on the drawer: `-90000` takes back $900.00 that never left it. */
  amount: Centavos;
  reasonCode: string;
  note?: string | null;
}

/** Fixes an earlier movement with a new one that points at it. The first is never edited. */
export function cashCorrection(
  corrects: CashMovement,
  input: CorrectionInput,
  actor: Actor,
): CashMovement {
  const ms = msOf(actor);
  if (!Number.isSafeInteger(input.amount) || input.amount === 0) {
    throw new PosError('invalid', 'a correction has an effect: an amount that is not 0');
  }
  return {
    id: uuidv7(ms),
    shift_id: corrects.shift_id,
    kind: 'correction',
    amount: input.amount,
    reason_code: reasonCode(input.reasonCode),
    note: noteOrNull(input.note),
    expense_category_id: null,
    corrects_id: corrects.id,
    created_at: instantOf(ms),
    created_by: actor.by,
    authorized_by: input.authorizedBy ?? null,
    // The proof that the PIN of `authorized_by` was typed (contract section 5.7). The
    // caller that asks for the PIN writes it; until it does, the server flags the act.
    authorization_proof: null,
    device_id: actor.deviceId,
    flags: [],
  };
}
