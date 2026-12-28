import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import {
  addLine,
  type Actor,
  openOrder,
  PosError,
  removeLine,
  replaceLine,
  sendLines,
  voidLine,
  voidWouldOverpay,
} from './orderDocs';
import { addPayment, type PaymentInput, reversePayment } from './paymentDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

/** A check of $90.00: a taco ($25.00) and a gringa ($65.00). */
function orderOf90() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  const one = addLine(empty, { item: PASTOR }, ana(1));
  return addLine(one, { item: GRINGA }, ana(2));
}

const checkOf = (order: ReturnType<typeof orderOf90>) => order.checks[0]?.id ?? '';
const cash = (order: ReturnType<typeof orderOf90>, more: Partial<PaymentInput>): PaymentInput => ({
  checkId: checkOf(order),
  method: 'cash',
  amount: 9000,
  tip: 0,
  tendered: 9000,
  mayAllowBigTip: true, // these cases are about the tip's cap; #858's PIN is in orderStore.tip.test
  ...more,
});

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'no refusal';
}

describe('a cash payment', () => {
  it('pays the check, keeps the tip apart and says the change', () => {
    const order = orderOf90();
    const paid = addPayment(
      order,
      cash(order, { amount: 9000, tip: 900, tendered: 10000 }),
      ana(10),
      SHIFT,
    );
    expect(paid.payments).toHaveLength(1);
    expect(paid.payments?.[0]).toMatchObject({
      check_id: checkOf(order),
      shift_id: SHIFT,
      method: 'cash',
      amount: 9000,
      tip: 900,
      tendered: 10000,
      change: 100,
      created_by: id(300),
      device_id: id(900),
    });
    expect(paid.totals).toMatchObject({ total: 9000, paid: 9000, due: 0, tip: 900 });
    expect(paid.checks[0]?.status).toBe('paid');
    // The sale is not changed by the payment, and the order stays open: closing is its own step.
    expect(paid.status).toBe('open');
  });

  it('gives the change of $500.00 on a $90.00 check', () => {
    const order = orderOf90();
    const paid = addPayment(order, cash(order, { amount: 9000, tendered: 50000 }), ana(10), SHIFT);
    expect(paid.payments?.[0]?.change).toBe(41000);
  });

  it('is refused when the cash handed over does not cover the amount and the tip', () => {
    const order = orderOf90();
    expect(
      refusal(() => addPayment(order, cash(order, { tip: 500, tendered: 9400 }), ana(10), SHIFT)),
    ).toBe('tendered_short');
  });

  it('needs the cash handed over', () => {
    const order = orderOf90();
    expect(
      refusal(() => addPayment(order, cash(order, { tendered: undefined }), ana(10), SHIFT)),
    ).toBe('tendered_short');
  });
});

describe('a card payment', () => {
  it('keeps the terminal it went through, and only a card does (#1399)', () => {
    const order = orderOf90();
    const TERMINAL = '0190aaaa-0000-7000-8000-000000000001';
    const base = { checkId: checkOf(order), amount: 9000, tip: 0, terminalId: TERMINAL };
    const card = addPayment(order, { ...base, method: 'card' }, ana(10), SHIFT);
    expect(card.payments?.[0]).toMatchObject({ terminal_id: TERMINAL });
    const cash = addPayment(order, { ...base, method: 'cash', tendered: 9000 }, ana(10), SHIFT);
    expect(cash.payments?.[0]).not.toHaveProperty('terminal_id');
    const none = addPayment(order, { ...base, method: 'card', terminalId: null }, ana(10), SHIFT);
    expect(none.payments?.[0]).not.toHaveProperty('terminal_id');
  });

  it('keeps the reference and has no change', () => {
    const order = orderOf90();
    const paid = addPayment(
      order,
      { checkId: checkOf(order), method: 'card', amount: 9000, tip: 1000, reference: ' 4242 ' },
      ana(10),
      SHIFT,
    );
    expect(paid.payments?.[0]).toMatchObject({ method: 'card', reference: '4242', tip: 1000 });
    expect(paid.payments?.[0]?.tendered ?? null).toBeNull();
    expect(paid.payments?.[0]?.change ?? null).toBeNull();
  });

  const card = (order: ReturnType<typeof orderOf90>, reference: string | null | undefined) =>
    addPayment(
      order,
      { checkId: checkOf(order), method: 'card', amount: 9000, tip: 0, reference },
      ana(10),
      SHIFT,
    );

  it('keeps no reference when there is none (D21); the corte lists such a payment', () => {
    const order = orderOf90();
    for (const none of ['   ', '', null, undefined]) {
      const paid = card(order, none).payments?.[0];
      expect(paid).toMatchObject({ method: 'card', amount: 9000 });
      expect(paid?.reference ?? null).toBeNull();
    }
  });

  it('keeps only the last digits or an approval code, never a card number', () => {
    const order = orderOf90();
    expect(card(order, 'AB12-34').payments?.[0]?.reference).toBe('AB12-34');
    expect(refusal(() => card(order, '4242424242424242'))).toBe('reference_invalid');
    expect(refusal(() => card(order, '4242 4242 4242 4242'))).toBe('reference_invalid');
    expect(refusal(() => card(order, '4242-4242-4242-4242'))).toBe('reference_invalid');
    expect(refusal(() => card(order, '42\n42'))).toBe('reference_invalid');
    expect(refusal(() => card(order, '<b>1</b>'))).toBe('reference_invalid');
  });
});

describe('a transfer payment (#173)', () => {
  const transfer = (order: ReturnType<typeof orderOf90>, reference: string | null | undefined) =>
    addPayment(
      order,
      { checkId: checkOf(order), method: 'transfer', amount: 9000, tip: 500, reference },
      ana(10),
      SHIFT,
    );

  it('keeps the tracking key, the tip apart, and has no tendered or change', () => {
    const paid = transfer(orderOf90(), ' MBAN01002312140012 ');
    expect(paid.payments?.[0]).toMatchObject({
      method: 'transfer',
      reference: 'MBAN01002312140012',
      amount: 9000,
      tip: 500,
    });
    expect(paid.payments?.[0]?.tendered ?? null).toBeNull();
    expect(paid.payments?.[0]?.change ?? null).toBeNull();
    expect(paid.checks[0]?.status).toBe('paid');
  });

  it('takes real key shapes, long digit runs included', () => {
    const order = orderOf90();
    for (let n = 0; n < 200; n++) {
      for (const key of [
        `MBAN01${String(10000000000000 + n * 7919)}`,
        `MBAN01${'7'.repeat(10)}${String(1000000000 + n * 104729)}`,
        `BNET01-X${String(n)}-2312140000`,
      ]) {
        expect(transfer(order, key).payments?.[0]?.reference).toBe(key);
      }
    }
  });

  it('keeps a key of only digits that is no card number or CLABE (#867, as the server does)', () => {
    const order = orderOf90();
    // 16 to 20 digits, none a Luhn number or a CLABE: numeric SPEI keys exist
    for (const key of [
      '1234567890123456',
      '4242424242424241',
      '4242 4242 4242 4241',
      '12345678901234567890',
    ]) {
      expect(transfer(order, key).payments?.[0]?.reference).toBe(key);
    }
  });

  it('finds a card number beside a stray number, like the server (#867)', () => {
    const order = orderOf90();
    for (const bad of [
      '99 4242 4242 4242 4242',
      '4242-4242-4242-4242 99',
      '7 4242 4242 4242 4242 5',
    ]) {
      expect(refusal(() => transfer(order, bad))).toBe('transfer_reference_invalid');
    }
  });

  it('needs a tracking key: a transfer nobody can find could hide money that never came', () => {
    const order = orderOf90();
    for (const none of ['   ', '', null, undefined]) {
      expect(refusal(() => transfer(order, none))).toBe('transfer_reference_invalid');
    }
  });

  // TM-1895 (waiter loop r66): one letter ("A") closed the sale; a key has at least 4 characters.
  it('refuses a key under 4 characters and keeps one of 4', () => {
    const order = orderOf90();
    for (const short of ['A', '7', 'AB', 'A1 ', ' 123 ']) {
      expect(refusal(() => transfer(order, short))).toBe('transfer_reference_invalid');
    }
    expect(transfer(order, 'AB12').payments?.[0]?.reference).toBe('AB12');
    expect(transfer(order, ' 1234 ').payments?.[0]?.reference).toBe('1234');
  });

  it('never keeps a card number or a CLABE, or anything that is not a short key', () => {
    const order = orderOf90();
    for (const bad of [
      '4242424242424242',
      '4242 4242 4242 4242',
      '012180004567891239',
      'CLABE 012180004567891239',
      'Ref 4242424242424242',
      'A 4242 4242 4242 4242',
      '378282246310005',
      'AMEX 3782-822463-10005',
      'x'.repeat(31),
      '12\n34',
      '<b>1</b>',
    ]) {
      expect(refusal(() => transfer(order, bad))).toBe('transfer_reference_invalid');
    }
  });
});

describe('an other payment (#173)', () => {
  const other = (order: ReturnType<typeof orderOf90>, reference: string | null | undefined) =>
    addPayment(
      order,
      { checkId: checkOf(order), method: 'other', amount: 9000, tip: 0, reference },
      ana(10),
      SHIFT,
    );

  it('keeps what it was, in the cashier words', () => {
    expect(other(orderOf90(), 'Vale 123 de Ñandú').payments?.[0]).toMatchObject({
      method: 'other',
      reference: 'Vale 123 de Ñandú',
    });
  });

  it('takes an accent typed as a letter and a combining mark', () => {
    expect(other(orderOf90(), 'Vale Ñandú').payments?.[0]?.reference).toBe('Vale Ñandú');
  });

  it('needs to say what it was, and refuses long numbers, other scripts digits and markup', () => {
    const order = orderOf90();
    for (const bad of [
      null,
      '',
      '  ',
      '4242424242424242',
      '４２４２４２４２４２４２４２４２',
      '٤٢٤٢٤٢٤٢٤٢٤٢٤٢',
      'x'.repeat(31),
      '<b>1</b>',
      'a\nb',
    ]) {
      expect(refusal(() => other(order, bad))).toBe('other_reference_invalid');
    }
  });
});

describe('several payments on one check', () => {
  it('a $90.00 check paid with $30.00 cash and $60.00 card closes with nothing due and the tip kept apart', () => {
    const order = orderOf90();
    const first = addPayment(order, cash(order, { amount: 3000, tendered: 3000 }), ana(10), SHIFT);
    expect(first.totals).toMatchObject({ paid: 3000, due: 6000 });
    expect(first.checks[0]?.status).toBe('open');
    const second = addPayment(
      first,
      { checkId: checkOf(order), method: 'card', amount: 6000, tip: 900, reference: '1234' },
      ana(11),
      SHIFT,
    );
    expect(second.totals).toMatchObject({ paid: 9000, due: 0, tip: 900, total: 9000 });
    expect(second.checks[0]?.status).toBe('paid');
    expect(second.payments).toHaveLength(2);
    expect(first.payments).toHaveLength(1);
  });

  it('refuses more than what is due, so the check is never over-paid', () => {
    const order = orderOf90();
    const first = addPayment(order, cash(order, { amount: 3000, tendered: 3000 }), ana(10), SHIFT);
    expect(
      refusal(() =>
        addPayment(first, cash(first, { amount: 6001, tendered: 6001 }), ana(11), SHIFT),
      ),
    ).toBe('over_due');
  });

  it('refuses a payment on a check that is already paid', () => {
    const order = orderOf90();
    const paid = addPayment(order, cash(order, {}), ana(10), SHIFT);
    expect(
      refusal(() => addPayment(paid, cash(paid, { amount: 100, tendered: 100 }), ana(11), SHIFT)),
    ).toBe('over_due');
  });
});

describe('changing the dishes of an order that has been paid', () => {
  it('cannot take a check below what was paid on it', () => {
    // A taco, a gringa and two more tacos: $140.00, all paid.
    const order = addLine(orderOf90(), { item: PASTOR, qty: 2 }, ana(3));
    const paid = addPayment(order, cash(order, { amount: 14000, tendered: 14000 }), ana(10), SHIFT);
    const line = paid.lines?.[0];
    expect(line).toBeDefined();
    expect(refusal(() => removeLine(paid, line?.id ?? '', ana(11)))).toBe('paid_over_total');
    // Fewer tacos is a new, cheaper line that replaces the old one.
    const merged = (paid.lines ?? []).find((each) => each.qty === '2');
    expect(merged).toBeDefined();
    expect(
      refusal(() => replaceLine(paid, merged?.id ?? '', { item: PASTOR, qty: 1 }, ana(11))),
    ).toBe('paid_over_total');
  });

  it('an order that another tablet left paid more than it costs can still get a dearer dish', () => {
    const order = orderOf90();
    const over = addPayment(order, cash(order, {}), ana(10), SHIFT);
    // A second tablet's payment of $20.00 for the same check, as a sync would bring it.
    const [first] = over.payments ?? [];
    const synced = {
      ...over,
      payments: [
        ...(over.payments ?? []),
        { ...first, id: id(950), amount: 2000, tendered: 2000, change: 0, tip: 0 },
      ],
    } as typeof over;
    const line = synced.lines?.[0];
    // A second taco raises the total, so what the check owes goes up: allowed.
    const more = replaceLine(synced, line?.id ?? '', { item: PASTOR, qty: 2 }, ana(11));
    expect(more.totals.total).toBe(11500);
  });

  it('a manager’s void of a sent dish cannot leave a paid check over-paid either', () => {
    const order = orderOf90();
    const ids = (order.lines ?? []).map((line) => line.id);
    const sent = sendLines(order, ids, null, ana(5));
    const paid = addPayment(sent, cash(sent, {}), ana(10), SHIFT);
    const first = paid.lines?.[0];
    expect(
      refusal(() =>
        voidLine(
          paid,
          first?.id ?? '',
          {
            reasonCode: 'mistake',
            wasPrepared: false,
            authorizedBy: id(300),
            authorizationProof: 'proof',
          },
          ana(11),
        ),
      ),
    ).toBe('paid_over_total');
  });

  it('says before the PIN that a void would be refused: voidWouldOverpay (#1280)', () => {
    const order = orderOf90();
    const ids = (order.lines ?? []).map((line) => line.id);
    const sent = sendLines(order, ids, null, ana(5));
    const first = sent.lines?.[0]?.id ?? '';
    expect(voidWouldOverpay(sent, first)).toBe(false);
    const paid = addPayment(sent, cash(sent, {}), ana(10), SHIFT);
    expect(voidWouldOverpay(paid, first)).toBe(true);
    // A part payment that the cheaper check still covers does not block the void.
    const part = addPayment(sent, cash(sent, { amount: 2500, tendered: 2500 }), ana(10), SHIFT);
    expect(voidWouldOverpay(part, part.lines?.[1]?.id ?? '')).toBe(false);
  });

  it('can still add dishes, and change one when the payment stays covered', () => {
    const order = orderOf90();
    const part = addPayment(order, cash(order, { amount: 2500, tendered: 2500 }), ana(10), SHIFT);
    const more = addLine(part, { item: PASTOR }, ana(11));
    expect(more.totals).toMatchObject({ total: 11500, paid: 2500, due: 9000 });
    const first = part.lines?.[0];
    const removed = removeLine(part, first?.id ?? '', ana(12));
    expect(removed.totals).toMatchObject({ total: 6500, paid: 2500, due: 4000 });
  });
});

describe('what is refused', () => {
  const bad: [string, Partial<PaymentInput>, string][] = [
    ['an amount with centavos fractions', { amount: 10.5, tendered: 11 }, 'amount_invalid'],
    ['a zero amount', { amount: 0, tendered: 100 }, 'amount_invalid'],
    ['a negative amount', { amount: -100, tendered: 100 }, 'amount_invalid'],
    ['a tip that is not whole centavos', { tip: 0.5 }, 'tip_invalid'],
    ['a negative tip', { tip: -100 }, 'tip_invalid'],
    ['a check the order does not have', { checkId: id(999) }, 'check_not_found'],
  ];
  it.each(bad)('%s', (_name, patch, code) => {
    const order = orderOf90();
    expect(refusal(() => addPayment(order, cash(order, patch), ana(10), SHIFT))).toBe(code);
  });

  it('a tip bigger than the check it goes with', () => {
    const order = orderOf90();
    expect(
      refusal(() => addPayment(order, cash(order, { tip: 9001, tendered: 18001 }), ana(10), SHIFT)),
    ).toBe('tip_invalid');
    // 100 % of the check is the most.
    const paid = addPayment(order, cash(order, { tip: 9000, tendered: 18000 }), ana(10), SHIFT);
    expect(paid.totals.tip).toBe(9000);
  });

  it('all the tips of a check together are at most the check’s total', () => {
    const order = orderOf90();
    const first = addPayment(
      order,
      cash(order, { amount: 100, tip: 9000, tendered: 9100 }),
      ana(10),
      SHIFT,
    );
    // Another 1-centavo payment cannot bring another full tip.
    expect(
      refusal(() =>
        addPayment(first, cash(first, { amount: 100, tip: 1, tendered: 101 }), ana(11), SHIFT),
      ),
    ).toBe('tip_invalid');
    const free = addPayment(first, cash(first, { amount: 100, tendered: 100 }), ana(11), SHIFT);
    expect(free.totals.tip).toBe(9000);
  });

  it('a huge tip is a PosError, not a MoneyError (#713)', () => {
    const base = orderOf90();
    const order = addPayment(
      base,
      cash(base, { amount: 100, tip: 100, tendered: 200 }),
      ana(10),
      SHIFT,
    );
    // The check already carries a tip, so the sum with this one would overflow.
    for (const tip of [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1]) {
      expect(
        refusal(() => addPayment(order, cash(order, { tip, tendered: 9000 }), ana(11), SHIFT)),
      ).toBe('tip_invalid');
    }
  });

  it('a payment with no tip is never refused for the tips already on the check', () => {
    const order = orderOf90();
    const first = addPayment(
      order,
      cash(order, { amount: 100, tip: 9000, tendered: 9100 }),
      ana(10),
      SHIFT,
    );
    // A dish comes off: the total ($65.00) is now below the tips taken ($90.00).
    const cheaper = removeLine(first, first.lines?.[0]?.id ?? '', ana(11));
    const next = addPayment(cheaper, cash(cheaper, { amount: 100, tendered: 100 }), ana(12), SHIFT);
    expect(next.payments).toHaveLength(2);
  });

  it('the last small payment of a table can carry the tip of the whole check', () => {
    const order = orderOf90();
    const first = addPayment(order, cash(order, { amount: 8000, tendered: 8000 }), ana(10), SHIFT);
    const last = addPayment(
      first,
      cash(first, { amount: 1000, tip: 7500, tendered: 8500 }),
      ana(11),
      SHIFT,
    );
    expect(last.totals).toMatchObject({ paid: 9000, tip: 7500, due: 0 });
  });

  it('a check that is not in the split', () => {
    const order = orderOf90();
    const out = {
      ...order,
      // #1054: a dropped check that owes something can be charged; one with nothing on it cannot.
      checks: order.checks.map((check) => ({
        ...check,
        in_split: false,
        totals: {
          ...check.totals,
          total: 0 as typeof check.totals.total,
          due: 0 as typeof check.totals.due,
        },
      })),
    };
    expect(refusal(() => addPayment(out, cash(out, {}), ana(10), SHIFT))).toBe('check_not_found');
  });

  it('a payment on an order that is not open', () => {
    const order = { ...orderOf90(), status: 'closed' as const };
    expect(refusal(() => addPayment(order, cash(order, {}), ana(10), SHIFT))).toBe(
      'order_not_open',
    );
  });

  it('a reference too long for the contract', () => {
    const order = orderOf90();
    expect(
      refusal(() =>
        addPayment(
          order,
          {
            checkId: checkOf(order),
            method: 'card',
            amount: 9000,
            tip: 0,
            reference: 'x'.repeat(41),
          },
          ana(10),
          SHIFT,
        ),
      ),
    ).toBe('reference_invalid');
  });
});

describe('reversing a payment (#803)', () => {
  const ask = {
    reasonCode: 'charged_wrong',
    note: null,
    authorizedBy: id(301),
    authorizationProof: 'proof',
  };
  const paidPart = () => {
    const order = orderOf90();
    return addPayment(order, cash(order, { amount: 4000, tendered: 4000 }), ana(10), SHIFT);
  };

  it('keeps the payment and adds who, who allowed it, why and the proof; the check owes again', () => {
    const paid = paidPart();
    const payment = paid.payments?.[0];
    expect(paid.totals.due).toBe(5000);
    const back = reversePayment(paid, payment?.id ?? '', { ...ask, note: '  Eran $40  ' }, ana(20));
    expect(back.payments).toHaveLength(1);
    expect(back.payments?.[0]?.reversal).toEqual({
      at: new Date(T + 20).toISOString(),
      by: id(300),
      authorized_by: id(301),
      authorization_proof: 'proof',
      reason_code: 'charged_wrong',
      note: 'Eran $40',
      device_id: id(900), // #1485: the device it was made on
    });
    expect(back.totals.paid).toBe(0);
    expect(back.totals.due).toBe(9000);
    expect(back.checks[0]?.status).toBe('open');
  });

  it('a check paid in full owes the money again', () => {
    const order = orderOf90();
    const paid = addPayment(order, cash(order, {}), ana(10), SHIFT);
    expect(paid.status).toBe('open');
    const back = reversePayment(paid, paid.payments?.[0]?.id ?? '', ask, ana(20));
    expect(back.totals.due).toBe(9000);
  });

  it('refuses without a manager, a reason, a known payment, an open order or twice', () => {
    const paid = paidPart();
    const pid = paid.payments?.[0]?.id ?? '';
    expect(
      refusal(() => reversePayment(paid, pid, { ...ask, authorizationProof: '' }, ana(20))),
    ).toBe('authorization_needed');
    expect(refusal(() => reversePayment(paid, pid, { ...ask, authorizedBy: '' }, ana(20)))).toBe(
      'authorization_needed',
    );
    expect(refusal(() => reversePayment(paid, pid, { ...ask, reasonCode: '' }, ana(20)))).toBe(
      'reason_needed',
    );
    expect(refusal(() => reversePayment(paid, id(999), ask, ana(20)))).toBe('payment_not_found');
    expect(
      refusal(() => reversePayment({ ...paid, status: 'closed' as const }, pid, ask, ana(20))),
    ).toBe('order_not_open');
    const once = reversePayment(paid, pid, ask, ana(20));
    expect(refusal(() => reversePayment(once, pid, ask, ana(30)))).toBe('already_reversed');
  });

  it('never reverses a QR payment on the tablet: the money is the provider’s, a refund returns it (#880)', () => {
    const paid = paidPart();
    const [payment] = paid.payments ?? [];
    const qr = { ...paid, payments: [{ ...payment, method: 'qr' as const }] } as typeof paid;
    expect(refusal(() => reversePayment(qr, payment?.id ?? '', ask, ana(20)))).toBe(
      'qr_refund_only',
    );
  });
});
