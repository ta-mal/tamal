import type { CashMovement, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { expectedCash } from './shiftDocs';
import { expectedCashOf } from './shiftRules';
import { uncountedCorrections } from './uncountedCorrections';

/**
 * #1758 (proposed, recommended default "pago-sin-corregir"): a tip payout is never corrected. A
 * correction another tablet wrote of one anyway changes nothing in the drawer, so the payout's
 * effect stays its own amount: never below zero, never past what it paid. The server's
 * `uncounted_corrections` (shared vector `drawer_tips_payout_corrected`; #1760's in
 * `uncountedCorrections.vectors.test.ts`).
 */

const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: id(900),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(150000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

function move(n: number, more: Partial<CashMovement>): CashMovement {
  return {
    id: id(800 + n),
    shift_id: SHIFT.id,
    kind: 'cash_out',
    amount: centavos(1000),
    reason_code: 'supplies',
    created_at: T0,
    created_by: id(300),
    device_id: id(900),
    ...more,
  };
}

// Carla paid Pedro his 36.83 card tip from the drawer
const PAYOUT = move(1, {
  kind: 'tip_payout',
  amount: centavos(3683),
  reason_code: 'waiter_card_tips',
  from_staff_id: id(11),
  covers_payment_ids: [id(8001)],
});
const fix = (n: number, amount: number, aim: string) =>
  move(n, { kind: 'correction', amount: centavos(amount), corrects_id: aim });
const PAID = 150000 - 3683;
const known = new Map([[SHIFT.id, SHIFT]]);
const drawer = (moves: CashMovement[]) => expectedCashOf(SHIFT, [], moves, known, []);

describe('a correction of a tip payout (#1758)', () => {
  it('never takes the payout below zero', () => {
    // +86.83 would make the payout read -50.00: the drawer receiving cash for paying a tip
    expect(drawer([PAYOUT, fix(2, 8683, PAYOUT.id)])).toBe(PAID);
  });

  it('never makes the payout pay past its tips', () => {
    expect(drawer([PAYOUT, fix(2, -10000, PAYOUT.id)])).toBe(PAID);
    expect(expectedCash(SHIFT, [], [PAYOUT, fix(2, -10000, PAYOUT.id)])).toBe(PAID);
  });

  it('ends the same whichever arrives first', () => {
    const late = fix(2, 8683, PAYOUT.id);
    expect(drawer([late, PAYOUT])).toBe(drawer([PAYOUT, late]));
    // #1760: with the payout not here yet it corrects nothing in the drawer: it counts nowhere
    expect(uncountedCorrections([late])).toEqual(new Map([[late.id, 'elsewhere']]));
    expect(uncountedCorrections([late, PAYOUT])).toEqual(new Map([[late.id, 'payout']]));
    expect(drawer([late])).toBe(150000);
  });

  it('changes nothing through a chain of corrections, nor a forged loop (#1760)', () => {
    const first = fix(2, 8683, PAYOUT.id);
    const second = fix(3, -20000, first.id);
    expect(drawer([second, PAYOUT, first])).toBe(PAID);
    const a = fix(4, 700, id(805));
    const b = fix(5, 300, a.id);
    expect(drawer([PAYOUT, a, b])).toBe(PAID);
  });

  it('changes nothing once the server marked it, though its payout is another drawer’s', () => {
    const marked = { ...fix(6, 8683, id(899)), flags: ['tip_amount_mismatch' as const] };
    expect(drawer([marked])).toBe(150000);
    // and it counts only in its own drawer's sum, as the server's corte reads it
    const elsewhere = { ...fix(7, 500, PAYOUT.id), shift_id: id(701) };
    expect(drawer([PAYOUT, elsewhere])).toBe(PAID);
  });

  it('leaves a correction of any other movement counting', () => {
    const out = move(3, { amount: centavos(2000) });
    expect(drawer([PAYOUT, out, fix(4, 500, out.id)])).toBe(PAID - 2000 + 500);
  });
});
