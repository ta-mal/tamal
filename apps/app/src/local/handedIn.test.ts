import type { CashMovement } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, shiftOf } from './fixtures.testing';
import { handedInOf } from './handedIn';
import { S } from '../strings';
import { myShiftOf } from './myShift';

/**
 * TM-2100 (proposed, recommended default, waiter loop r114): once the cashier taps "Recibir", the
 * waiter's Mi turno keeps a read-only line per receipt: how much, to whom, at what time.
 */
const ANA = id(300);
const BETO = id(301);
const SHIFT = shiftOf(700);
const staffNames = new Map([
  [ANA, 'Ana López'],
  [BETO, 'Beto Ruiz'],
]);

let n = 9000;
const receipt = (amount: number, more: Partial<CashMovement> = {}): CashMovement =>
  ({
    id: id(n++),
    shift_id: SHIFT.id,
    kind: 'cash_in',
    amount,
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA,
    covers_payment_ids: [],
    created_at: '2026-12-13T18:00:00Z',
    created_by: BETO,
    device_id: SHIFT.device_id,
    ...more,
  }) as unknown as CashMovement;

const run = (movements: CashMovement[], more: Partial<Parameters<typeof handedInOf>[0]> = {}) =>
  handedInOf({
    movements,
    staffId: ANA,
    staffNames,
    today: '2026-12-13',
    dayOf: () => '2026-12-13',
    ...more,
  });

describe('handedInOf (TM-2100)', () => {
  it('lists a receipt of her cash with the cashier first name, the time and the centavos', () => {
    const r = receipt(17000);
    expect(run([r])).toEqual([
      { id: r.id, amount: 17000, cashier: 'Beto', at: '2026-12-13T18:00:00Z' },
    ]);
  });

  it('is one line per receipt, oldest first', () => {
    const late = receipt(3000, { created_at: '2026-12-13T20:00:00Z' });
    const early = receipt(5000);
    expect(run([late, early]).map((h) => h.amount)).toEqual([5000, 3000]);
  });

  it('leaves out other people, other kinds, other days and refused receipts', () => {
    const other = receipt(100, { from_staff_id: BETO });
    const out = receipt(100, { kind: 'cash_out', from_staff_id: null });
    const payout = receipt(100, { kind: 'tip_payout', covers_payment_ids: [id(1)] });
    expect(run([other, out, payout])).toEqual([]);
    expect(run([receipt(100)], { dayOf: () => '2026-12-12' })).toEqual([]);
    expect(run([receipt(100)], { today: null })).toEqual([]);
  });

  it('follows a correction of the receipt, and drops a line corrected to nothing', () => {
    const r = receipt(17000);
    const fix = (amount: number) =>
      receipt(amount, {
        kind: 'correction',
        corrects_id: r.id,
        from_staff_id: null,
        covers_payment_ids: null,
      });
    expect(run([r, fix(-2000)])[0]?.amount).toBe(15000);
    expect(run([r, fix(-17000)])).toEqual([]);
  });

  it('leaves out a receipt of a closed corte the server held as not a manager`s', () => {
    const held = receipt(100, { from_shift_id: id(701), flags: ['permission_missing'] });
    expect(run([held])).toEqual([]);
  });

  it('does not let a correction the server held lower a receipt of another corte`s cash', () => {
    const left = receipt(17000, { from_shift_id: id(701) });
    const held = receipt(-2000, {
      kind: 'correction',
      corrects_id: left.id,
      from_staff_id: null,
      covers_payment_ids: null,
      flags: ['permission_missing'],
    });
    const fine = { ...held, id: id(8999), flags: [] } as CashMovement;
    expect(run([left, held])[0]?.amount).toBe(17000);
    expect(run([left, fine])[0]?.amount).toBe(15000);
    // a drawer's own receipt is read as its own corrections say
    const own = receipt(17000);
    expect(run([own, { ...held, corrects_id: own.id }])[0]?.amount).toBe(15000);
  });

  it('names no cashier it does not know', () => {
    expect(run([receipt(100, { created_by: id(399) })])[0]?.cashier).toBeNull();
  });
});

describe('the wording of the line (TM-2100)', () => {
  const say = S.pos.mine.handedIn;
  it('says the time, and a date first only when the receipt is of another calendar day', () => {
    expect(say('$170.00', 'Beto', { date: null, time: '12:00 p. m.' })).toBe(
      'Entregaste $170.00 a Beto a las 12:00 p. m.',
    );
    expect(say('$170.00', 'Beto', { date: 'dom 28 dic', time: '11:30 p. m.' })).toBe(
      'Entregaste $170.00 a Beto el dom 28 dic a las 11:30 p. m.',
    );
    expect(say('$170.00', null, null)).toBe('Entregaste $170.00 al cajero');
  });
});

describe('myShiftOf, the hand-in she made (TM-2100)', () => {
  it('shows it after the cash is received, when nothing is left to hand in', () => {
    const shift = myShiftOf({
      orders: [],
      shifts: [SHIFT],
      staffId: ANA,
      locationId: LOCATION_ID,
      today: '2026-12-13',
      dayOf: () => '2026-12-13',
      pendingOrderIds: new Set(),
      movements: [receipt(17000)],
      staffNames,
    });
    expect(shift.toHandIn).toBe(0);
    expect(shift.handedIn).toMatchObject([{ amount: 17000, cashier: 'Beto' }]);
  });
});
