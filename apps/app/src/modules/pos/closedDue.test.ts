import type { Order, OrderEvent } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../local/fixtures.testing';
import { closedDue, MAX_CANDIDATES } from './closedDue';
import { r96, r96BRangMore } from './closedDue.testing';

describe('what a closed bill still owes (#1988, waiter loop r96)', () => {
  it('is the Gringa another tablet rang offline before the close, named', () => {
    const due = closedDue(r96().merged);
    expect(due?.due).toBe(6500);
    expect(due?.lines?.map((l) => l.name)).toEqual(['Gringa']);
  });

  it('is nothing on the bill the closing tablet charged in full', () => {
    expect(r96().closedByB.status).toBe('closed');
    expect(closedDue(r96().closedByB)).toBeNull();
  });

  it('says the amount alone when the newest dishes do not add up to it', () => {
    // B charged $20.00 of the $25.00 taco: $70.00 is due, and no run of newest dishes makes it
    const { merged } = r96(2000);
    expect(merged.status).toBe('closed');
    expect(closedDue(merged)).toEqual({ due: 7000, lines: null });
  });

  it('names the offline dish, not a dish the closing tablet rang later at the same price', () => {
    const merged = r96BRangMore();
    expect(merged.status).toBe('closed');
    const due = closedDue(merged);
    expect(due?.due).toBe(6500);
    expect(due?.lines?.map((l) => l.name)).toEqual(['Gringa']);
  });

  it('names nothing when a third tablet’s paid dish could be it as well as the offline one', () => {
    const merged = r96BRangMore('C');
    expect(merged.status).toBe('closed');
    expect(closedDue(merged)).toEqual({ due: 6500, lines: null });
  });

  it('names nothing when there are too many dishes to choose from', () => {
    const { merged } = r96();
    const [taco] = merged.lines ?? [];
    if (taco === undefined) throw new Error('r96 has a taco');
    const many = Array.from({ length: MAX_CANDIDATES }, (_, n) => ({
      ...taco,
      id: `${taco.id.slice(0, -4)}${String(1000 + n)}`,
    }));
    const big = { ...merged, lines: [...(merged.lines ?? []), ...many] };
    expect(closedDue(big)?.lines).toBeNull();
  });

  it('names nothing once a payment was reversed: the due is then a paid dish', () => {
    const { merged } = r96();
    const [paid] = merged.payments ?? [];
    if (paid === undefined) throw new Error('r96 has a payment');
    const reversal = { at: paid.created_at, by: id(301), reason_code: 'error' };
    const reversed = computeOrder({ ...merged, payments: [{ ...paid, reversal }] });
    expect(closedDue(reversed)).toEqual({ due: 9000, lines: null });
  });

  it('is nothing on an open bill', () => {
    expect(closedDue({ ...r96().merged, status: 'open' })).toBeNull();
  });
});

describe('a bill a guest left without paying (#1994) owes no "Falta cobrar"', () => {
  const walk: OrderEvent = {
    id: id(501),
    kind: 'walked_out',
    at: '2026-12-28T20:00:40Z',
    by: id(11),
    authorized_by: id(301),
    device_id: id(900),
    data: { cycle: 0, amount: 8000 },
  };
  const walkedOut = (due: number, events: OrderEvent[] = [walk]): Order =>
    ({
      id: id(9),
      location_id: LOCATION_ID,
      status: 'closed',
      folio: 'A-1',
      lines: [],
      checks: [],
      payments: [],
      events,
      reopen_count: 0,
      totals: {
        gross: 13000 + due - 8000,
        subtotal: 0,
        discount: 0,
        tax: 0,
        total: 13000 + due - 8000,
        tip: 0,
        paid: 5000,
        due,
      },
    }) as unknown as Order;

  it('is nothing when the manager let the unpaid rest go', () => {
    expect(closedDue(walkedOut(8000))).toBeNull();
  });

  it('is only a dish added after the walkout, never the rest the manager allowed', () => {
    expect(closedDue(walkedOut(10000))?.due).toBe(2000);
  });

  it('is the whole due while the walkout does not count (no manager)', () => {
    expect(closedDue(walkedOut(8000, [{ ...walk, authorized_by: null }]))?.due).toBe(8000);
  });
});
