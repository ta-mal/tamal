import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, hasUnsentDish, openOrder, sendLines, walkOut } from './orderDocs';
import { addPayment } from './paymentDocs';

/**
 * #1994 (proposed, recommended default "fuga-gerente"): "Se fue sin pagar". With a manager's PIN
 * the device closes the open bill and adds a `walked_out` event at the same instant, naming the
 * cycle and what was still owed. The payments taken stay as they were.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const MANAGER = id(301);
const PROOF = 'cHJvb2Y=';
const SHIFT = id(702);
const auth = { eventId: id(990), authorizedBy: MANAGER, authorizationProof: PROOF };

/** A Taco ($25.00) and a Gringa ($65.00) sent, $50.00 paid in cash: $40.00 still owed. */
function partPaid(): Order {
  let order = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  order = addLine(order, { item: PASTOR }, ana(1));
  order = addLine(order, { item: GRINGA }, ana(2));
  order = sendLines(
    order,
    (order.lines ?? []).map((l) => l.id),
    null,
    ana(3),
  );
  const checkId = order.checks[0]?.id ?? '';
  return addPayment(
    order,
    { checkId, method: 'cash', amount: 5000, tip: 0, tendered: 5000 },
    ana(4),
    SHIFT,
  );
}

describe('walkOut (#1994)', () => {
  it('closes the bill with a closed and a walked_out event at one instant; payments untouched', () => {
    const before = partPaid();
    expect(before.totals.due).toBe(4000);
    const after = walkOut(before, { ...auth, note: '  se fueron por la puerta  ' }, ana(10));
    const at = new Date(T + 10).toISOString();
    expect(after.status).toBe('closed');
    expect(after.closed_at).toBe(at);
    expect(after.payments).toEqual(before.payments);
    expect(after.totals.due).toBe(4000);
    const closed = after.events?.filter((e) => e.kind === 'closed') ?? [];
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ at, by: id(300), data: {} });
    const walked = after.events?.filter((e) => e.kind === 'walked_out') ?? [];
    expect(walked).toEqual([
      expect.objectContaining({
        id: id(990),
        at,
        by: id(300),
        device_id: id(900),
        authorized_by: MANAGER,
        authorization_proof: PROOF,
        note: 'se fueron por la puerta',
        data: { cycle: 0, amount: 4000 },
      }),
    ]);
  });

  it('names the cycle the bill is in (its reopen count) and keeps no note when none', () => {
    const after = walkOut({ ...partPaid(), reopen_count: 2 }, { ...auth, note: null }, ana(10));
    const walked = after.events?.find((e) => e.kind === 'walked_out');
    expect(walked?.data).toEqual({ cycle: 2, amount: 4000 });
    expect(walked?.note ?? null).toBeNull();
  });

  it('refuses a bill that is not open', () => {
    const closed = { ...partPaid(), status: 'closed' } as Order;
    expect(() => walkOut(closed, auth, ana(10))).toThrow(
      expect.objectContaining({ code: 'order_not_open' }),
    );
  });

  it('refuses when nothing is owed', () => {
    let order = partPaid();
    order = addPayment(
      order,
      { checkId: order.checks[0]?.id ?? '', method: 'card', amount: 4000, tip: 0 },
      ana(5),
      SHIFT,
    );
    expect(order.totals.due).toBe(0);
    expect(() => walkOut({ ...order, status: 'open' }, auth, ana(10))).toThrow(
      expect.objectContaining({ code: 'nothing_due' }),
    );
  });

  // round 1 (skeptic): a dish nobody sent (or held "En espera") was never cooked: send or remove it
  it('refuses while a live dish is not sent, held or not; a voided one does not count', () => {
    const order = addLine(partPaid(), { item: PASTOR }, ana(5));
    expect(() => walkOut(order, auth, ana(10))).toThrow(
      expect.objectContaining({ code: 'walkout_unsent' }),
    );
    const held = {
      ...order,
      lines: (order.lines ?? []).map((l) => (l.sent_at == null ? { ...l, held: true } : l)),
    };
    expect(() => walkOut(held, auth, ana(10))).toThrow(
      expect.objectContaining({ code: 'walkout_unsent' }),
    );
    expect(hasUnsentDish(order)).toBe(true);
    expect(hasUnsentDish(partPaid())).toBe(false);
  });

  it('refuses while a guest pays by QR', () => {
    const order = partPaid();
    const qr = {
      id: id(951),
      kind: 'qr_checkout_started',
      at: new Date(T + 5).toISOString(),
      by: id(300),
      device_id: id(900),
      data: {
        checkout_id: id(952),
        check_id: order.checks[0]?.id ?? '',
        amount: 4000,
        tip: 0,
        hold_until: new Date(T + 600_000).toISOString(),
      },
    } as OrderEvent;
    const withQr = { ...order, events: [...(order.events ?? []), qr] };
    expect(() => walkOut(withQr, auth, ana(10))).toThrow(
      expect.objectContaining({ code: 'qr_in_progress' }),
    );
  });

  it("needs a manager's PIN every time, and a note of at most 200 characters", () => {
    const order = partPaid();
    expect(() => walkOut(order, { ...auth, authorizedBy: '' }, ana(10))).toThrow(
      expect.objectContaining({ code: 'authorization_needed' }),
    );
    expect(() => walkOut(order, { ...auth, authorizationProof: '' }, ana(10))).toThrow(
      expect.objectContaining({ code: 'authorization_needed' }),
    );
    expect(() => walkOut(order, { ...auth, note: 'x'.repeat(201) }, ana(10))).toThrow(
      expect.objectContaining({ code: 'invalid' }),
    );
    expect(walkOut(order, { ...auth, note: 'x'.repeat(200) }, ana(10)).status).toBe('closed');
  });
});
