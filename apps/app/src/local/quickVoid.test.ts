import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { addLine, openOrder, sendLines, voidLine } from './orderDocs';
import { canQuickVoid, QUICK_VOID_UI_MS } from './quickVoid';

const T = Date.parse('2026-12-13T18:00:00Z');
const ANA = id(300);
const LUIS = id(302);
const actor = (n: number, by = ANA) => ({ by, deviceId: id(900), now: T + n });

function sentOrder(sender = ANA): Order {
  let order = openOrder(
    {
      location: { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' },
      folio: 'A-0001',
      table: { id: id(401), label: '1' },
    },
    actor(0, sender),
  );
  order = addLine(order, { item: PASTOR }, actor(1, sender));
  const [line] = order.lines ?? [];
  return sendLines(order, [line?.id ?? ''], null, actor(1000, sender));
}

const lineOf = (order: Order) => {
  const [line] = order.lines ?? [];
  if (line === undefined) throw new Error('no line');
  return line;
};

const withEvent = (order: Order, event: Partial<OrderEvent>): Order => ({
  ...order,
  events: [
    ...(order.events ?? []),
    {
      id: id(777),
      kind: 'kitchen_ready',
      at: new Date(T + 5000).toISOString(),
      by: id(303),
      authorized_by: null,
      device_id: id(901),
      reason_code: null,
      note: null,
      data: {},
      ...event,
    },
  ],
});

describe('the quick void the tablet offers (#2049)', () => {
  const sentAt = T + 1000;

  it('uses the contract window (vectors test checks the number)', () => {
    expect(QUICK_VOID_UI_MS).toBe(90_000);
  });

  it('holds for the sender, inside the window', () => {
    const order = sentOrder();
    expect(canQuickVoid(order, lineOf(order), ANA, sentAt + 10_000)).toBe(true);
    expect(canQuickVoid(order, lineOf(order), ANA, sentAt)).toBe(true);
  });

  it('holds at 90 s exactly and not a millisecond later', () => {
    const order = sentOrder();
    expect(canQuickVoid(order, lineOf(order), ANA, sentAt + 90_000)).toBe(true);
    expect(canQuickVoid(order, lineOf(order), ANA, sentAt + 90_001)).toBe(false);
  });

  it('does not hold before the send (a clock that went back)', () => {
    const order = sentOrder();
    expect(canQuickVoid(order, lineOf(order), ANA, sentAt - 1)).toBe(false);
  });

  it('does not hold for another waiter', () => {
    const order = sentOrder();
    expect(canQuickVoid(order, lineOf(order), LUIS, sentAt + 5000)).toBe(false);
  });

  it('does not hold for a line nobody sent or one already voided', () => {
    let order = openOrder(
      {
        location: {
          id: LOCATION_ID,
          timezone: 'America/Mexico_City',
          business_day_cutoff: '04:00',
        },
        folio: 'A-0002',
        table: { id: id(401), label: '1' },
      },
      actor(0),
    );
    order = addLine(order, { item: PASTOR }, actor(1));
    expect(canQuickVoid(order, lineOf(order), ANA, sentAt)).toBe(false);
    const sent = sentOrder();
    const voided = voidLine(
      sent,
      lineOf(sent).id,
      {
        reasonCode: 'wrong_item',
        wasPrepared: false,
        authorizedBy: null,
        authorizationProof: null,
      },
      actor(3000),
    );
    expect(canQuickVoid(voided, lineOf(voided), ANA, sentAt + 5000)).toBe(false);
  });

  it('does not hold when a sent event names the line with another person', () => {
    const order = withEvent(sentOrder(), {
      kind: 'sent',
      by: LUIS,
      data: { line_ids: [lineOf(sentOrder()).id] },
    });
    // The line id is generated per order: rebuild with the real id.
    const real = sentOrder();
    const named = withEvent(real, {
      kind: 'sent',
      by: LUIS,
      data: { line_ids: [lineOf(real).id] },
    });
    expect(canQuickVoid(named, lineOf(named), ANA, sentAt + 5000)).toBe(false);
    expect(order.events?.length).toBeGreaterThan(0);
  });

  it.each(['kitchen_ready', 'served', 'allergy_checked'] as const)(
    'does not hold once a %s names the line',
    (kind) => {
      const real = sentOrder();
      const started = withEvent(real, { kind, data: { line_ids: [lineOf(real).id] } });
      expect(canQuickVoid(started, lineOf(started), ANA, sentAt + 5000)).toBe(false);
    },
  );

  it('does not hold once a Rehacer names the line', () => {
    const real = sentOrder();
    const remade = withEvent(real, { kind: 'line_remade', data: { line_id: lineOf(real).id } });
    expect(canQuickVoid(remade, lineOf(remade), ANA, sentAt + 5000)).toBe(false);
  });

  it('still holds when the kitchen marked another line', () => {
    const real = sentOrder();
    const other = withEvent(real, { kind: 'kitchen_ready', data: { line_ids: [id(999)] } });
    expect(canQuickVoid(other, lineOf(other), ANA, sentAt + 5000)).toBe(true);
  });

  it('does not hold for the rest a partial void left', () => {
    let order = sentOrder();
    order = {
      ...order,
      lines: (order.lines ?? []).map((l) => ({ ...l, qty: '3' as typeof l.qty })),
    };
    const whole = lineOf(order);
    const after = voidLine(
      order,
      whole.id,
      {
        reasonCode: 'wrong_item',
        wasPrepared: false,
        authorizedBy: null,
        authorizationProof: null,
        qty: 1,
      },
      actor(3000),
    );
    const rest = (after.lines ?? []).find((l) => l.void == null);
    expect(rest).toBeDefined();
    expect(canQuickVoid(after, rest ?? whole, ANA, sentAt + 4000)).toBe(false);
  });
});
