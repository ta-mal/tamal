import type { Order, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { formatCentavos, S } from '../../../strings';
import {
  groupTotal,
  handOutAsk,
  liveAsk,
  owedLine,
  paidLine,
  paidMethods,
  pickupGroups,
} from './pickupGroups';

// #1817: a paid bag and its "+ Agregar" bills are one card of "Para llevar".

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function bill(n: number, total: number, payments: Partial<Payment>[], addOnOf?: number): Order {
  return {
    id: uuid(n),
    folio: `D-000${String(n)}`,
    totals: { total },
    payments: payments.map((p, i) => ({
      id: uuid(100 + n * 10 + i),
      method: 'cash',
      created_at: `2026-12-27T18:0${String(n)}:0${String(i)}Z`,
      reversal: null,
      ...p,
    })),
    events: [
      {
        id: uuid(500 + n),
        kind: 'opened',
        at: '2026-12-27T18:00:00Z',
        data: addOnOf === undefined ? {} : { add_on_of: uuid(addOnOf) },
      },
    ],
  } as unknown as Order;
}

describe('the cards of "Para llevar" (#1817)', () => {
  it('puts a + Agregar bill under the bag it names, and adds their totals', () => {
    const lucia = bill(1, 16000, [{ method: 'transfer' }]);
    const other = bill(2, 9000, [{ method: 'card' }]);
    const beer = bill(3, 4500, [{ method: 'cash' }], 1);
    const groups = pickupGroups([lucia, other, beer]);
    expect(groups.map((g) => g.orders.map((o) => o.folio))).toEqual([
      ['D-0001', 'D-0003'],
      ['D-0002'],
    ]);
    expect(groupTotal(groups[0]?.orders ?? [])).toBe(20500);
    expect(paidMethods(groups[0]?.orders ?? [])).toEqual(['transfer', 'cash']);
  });

  it('a + Agregar bill whose bag no longer waits is a card of its own', () => {
    const beer = bill(3, 4500, [{ method: 'cash' }], 1);
    expect(pickupGroups([beer]).map((g) => g.lead.id)).toEqual([beer.id]);
  });

  it('a reversed payment is not how it was paid', () => {
    const fixed = bill(4, 16000, [
      {
        method: 'card',
        reversal: { at: '2026-12-27T18:05:00Z' } as NonNullable<Payment['reversal']>,
      },
      { method: 'transfer' },
    ]);
    expect(paidMethods([fixed])).toEqual(['transfer']);
  });

  it('the card names how it was paid, and a bag closed at $0.00 (#1854) says it had no charge', () => {
    expect(paidLine([bill(5, 16000, [{ method: 'transfer' }, { method: 'cash' }])])).toBe(
      'Pagado · Transferencia · Efectivo',
    );
    expect(paidLine([bill(6, 0, [])])).toBe('Cerrada sin cobro');
  });

  it('a bag with a dish added after it was paid (#1988) says what it still owes', () => {
    const paid = { ...bill(7, 16000, [{ method: 'cash' }]), status: 'closed' } as Order;
    expect(owedLine([paid])).toBeNull();
    const owes = { ...paid, totals: { total: 19500, due: 3500 } } as unknown as Order;
    expect(owedLine([owes, bill(8, 5000, [{ method: 'card' }], 7)])).toBe('Falta cobrar $35.00');
  });
});

// #2168 (proposed, recommended default): Entregar on a bag that still owes asks once.
describe('what Entregar asks before handing a bag out (#2168)', () => {
  const closed = (order: Order, due = 0) =>
    ({ ...order, status: 'closed', totals: { ...order.totals, due } }) as unknown as Order;

  it('a bag that still owes asks, with the amount and the bill to charge it on', () => {
    const owes = closed(bill(9, 28000, [{ method: 'cash' }]), 12000);
    const ask = handOutAsk([owes]);
    expect(ask?.due).toBe(12000);
    expect(ask?.payOn.id).toBe(owes.id);
    expect(S.pos.floor.pickupOwesAsk(formatCentavos(12000))).toBe(
      'Falta cobrar $120.00. ¿Cobrar ahora o entregar sin cobrar?',
    );
  });

  it('what the bag owes adds up its bills, and Cobrar goes to the first one that owes', () => {
    const paid = closed(bill(10, 16000, [{ method: 'transfer' }]));
    const extra = closed(bill(11, 9000, [{ method: 'cash' }], 10), 4500);
    const ask = handOutAsk([paid, extra]);
    expect(ask?.due).toBe(4500);
    expect(ask?.payOn.id).toBe(extra.id);
  });

  it('the question reads the bag as it is now: another tablet may charge, reopen or hand it out', () => {
    const owes = closed(bill(14, 28000, [{ method: 'cash' }]), 12000);
    const lead = owes.id;
    expect(liveAsk(pickupGroups([owes]), lead)?.ask.due).toBe(12000);
    // a dish more was rung: the amount asked follows
    const more = closed(bill(14, 32500, [{ method: 'cash' }]), 16500);
    expect(liveAsk(pickupGroups([more]), lead)?.ask.due).toBe(16500);
    // charged on another tablet: nothing to ask
    expect(liveAsk(pickupGroups([closed(bill(14, 28000, [{ method: 'cash' }]))]), lead)).toBeNull();
    // reopened or handed out elsewhere: the bag no longer waits
    expect(liveAsk(pickupGroups([]), lead)).toBeNull();
    expect(liveAsk(pickupGroups([owes]), null)).toBeNull();
  });

  it('a paid bag and one closed at $0.00 hand out with no question', () => {
    expect(handOutAsk([closed(bill(12, 16000, [{ method: 'card' }]))])).toBeNull();
    expect(handOutAsk([closed(bill(13, 0, []))])).toBeNull();
  });
});
