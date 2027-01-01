import type { CashMovement, Payment, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, shiftOf } from './fixtures.testing';
import { handedInOf } from './handedIn';
import { S } from '../strings';
import { handedInLine } from '../stringsDollars';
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

describe('a hand-in with dollars (TM-2105, merge review)', () => {
  // Ana took US$20.00 at 17.25 ($345.00) for a $260.00 bill and gave $85.00 from her pocket; a
  // $100.00 peso sale beside it in the mixed case
  const pay = (n: number, amount: number, usd: boolean): Payment =>
    ({
      id: id(8100 + n),
      method: 'cash',
      amount,
      tip: 0,
      at_table: true,
      created_by: ANA,
      ...(usd ? { usd: { amount: 2000, rate: '17.25' }, tendered: 34500, change: 8500 } : {}),
    }) as unknown as Payment;
  const DOLLARS = pay(1, 26000, true);
  const PESOS = pay(2, 10000, false);
  const payments = new Map([DOLLARS, PESOS].map((p) => [p.id, p]));

  it('names the dollars a receipt took whole, and what they were worth', () => {
    const r = receipt(26000, { covers_payment_ids: [DOLLARS.id] });
    expect(run([r], { payments })).toMatchObject([
      { amount: 26000, usd: { amount: 2000, tendered: 34500 } },
    ]);
  });

  it('a receipt below what it names took no dollars (as the server’s `_covered_here`)', () => {
    const r = receipt(20000, { covers_payment_ids: [DOLLARS.id] });
    expect(run([r], { payments })[0]?.usd).toBeUndefined();
  });

  // a closed shift left Ana the US$20.00; the next shift's left receipt names no payments
  const CLOSED = {
    ...shiftOf(701),
    status: 'closed',
    close: {
      hand_ins_left: [
        {
          staff_id: ANA,
          amount: 26000,
          payments: [{ payment_id: DOLLARS.id, amount: 26000 }],
        },
      ],
    },
  } as unknown as Shift;
  const leftReceipt = (amount: number, more: Partial<CashMovement> = {}) =>
    receipt(amount, { from_shift_id: CLOSED.id, covers_payment_ids: null, ...more });

  it('a left receipt that completes what the close left brings its dollars (`leftHere`)', () => {
    const r = leftReceipt(26000);
    expect(run([r], { payments, shifts: [CLOSED] })).toMatchObject([
      { amount: 26000, usd: { amount: 2000, tendered: 34500 } },
    ]);
  });

  it('a partial left receipt brings none; the one that completes it does', () => {
    const first = leftReceipt(20000);
    const rest = leftReceipt(6000, { created_at: '2026-12-13T19:00:00Z' });
    const lines = run([first, rest], { payments, shifts: [CLOSED] });
    expect(lines.map((h) => h.usd?.amount ?? 0)).toEqual([0, 2000]);
  });

  it('a held correction counts against the dollars, as the server’s `_covered_here`', () => {
    const OTHER = shiftOf(702);
    const r = receipt(26000, {
      shift_id: OTHER.id,
      from_shift_id: SHIFT.id,
      covers_payment_ids: [DOLLARS.id],
    });
    const fix = {
      id: id(9990),
      shift_id: OTHER.id,
      kind: 'correction',
      amount: -1000,
      reason_code: 'counted_wrong',
      corrects_id: r.id,
      flags: ['permission_missing'],
      created_at: '2026-12-13T18:30:00Z',
      created_by: BETO,
      device_id: OTHER.device_id,
    } as unknown as CashMovement;
    expect(run([r, fix], { payments })[0]?.usd).toBeUndefined();
  });

  it('says "Entregaste US$20.00 a Beto y recibiste $85.00", and the mixed case', () => {
    const at = { date: null, time: '12:00 p. m.' };
    const usd = { amount: 2000, tendered: 34500 };
    expect(handedInLine(26000, usd, 'Beto', at)).toBe(
      'Entregaste US$20.00 a Beto y recibiste $85.00 a las 12:00 p. m.',
    );
    expect(handedInLine(36000, usd, 'Beto', at)).toBe(
      'Entregaste US$20.00 y $15.00 a Beto a las 12:00 p. m.',
    );
    expect(handedInLine(34500, usd, null, null)).toBe('Entregaste US$20.00 al cajero');
    expect(handedInLine(17000, undefined, 'Beto', at)).toBe(
      S.pos.mine.handedIn('$170.00', 'Beto', at),
    );
  });
});
