import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { GRINGA, id, item, LOCATION_ID, PASTOR } from '../../local/fixtures.testing';
import { type Actor, addLine, closeIfPaid, openOrder } from '../../local/orderDocs';
import { addPayment } from '../../local/paymentDocs';

/**
 * #1988, waiter loop r96, in tablet documents: tablet A (Ana) sends a Taco al pastor ($25.00) on
 * Mesa 6, goes offline and rings a Gringa ($65.00); tablet B (Beto), which never saw it, charges
 * $25.00 in cash and closes the bill. `merged` is what the server keeps and both tablets pull.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-28T20:00:00Z');
export const DEVICE_A = id(900);
export const DEVICE_B = id(901);
const ana = (offset: number): Actor => ({ by: id(300), deviceId: DEVICE_A, now: T + offset });
const beto = (offset: number): Actor => ({ by: id(301), deviceId: DEVICE_B, now: T + offset });

export function r96(paid = 2500): { closedByB: Order; merged: Order } {
  const open = openOrder(
    { location: LOCATION, folio: 'A-0006', table: { id: id(406), label: '6' } },
    ana(0),
  );
  const sent = addLine(open, { item: PASTOR }, ana(1_000));
  const offlineOnA = addLine(sent, { item: GRINGA }, ana(3_000));
  const check = sent.checks[0]?.id ?? '';
  const charged = addPayment(
    sent,
    { checkId: check, method: 'cash', amount: paid, tip: 0, tendered: paid },
    beto(5_000),
    id(700),
  );
  const closedByB = closeIfPaid(charged, beto(5_000));
  const gringa = (offlineOnA.lines ?? []).at(-1);
  const merged = computeOrder({
    ...closedByB,
    status: 'closed',
    closed_at: closedByB.closed_at ?? new Date(T + 5_000).toISOString(),
    lines: [...(closedByB.lines ?? []), ...(gringa === undefined ? [] : [gringa])],
  });
  return { closedByB, merged };
}

/**
 * The same, but after A went offline a Cerveza at the Gringa's price was rung on the table, by
 * B itself or (`by` C) by a third tablet online, and B charged the taco and the Cerveza: the
 * newest dish is the paid Cerveza, the one owed is A's Gringa.
 */
export function r96BRangMore(by: 'B' | 'C' = 'B'): Order {
  const open = openOrder(
    { location: LOCATION, folio: 'A-0007', table: { id: id(407), label: '7' } },
    ana(0),
  );
  const sent = addLine(open, { item: PASTOR }, ana(1_000));
  const offlineOnA = addLine(sent, { item: GRINGA }, ana(3_000));
  const carla: Actor = { by: id(302), deviceId: id(902), now: T + 4_000 };
  const onB = addLine(sent, { item: item(203, 'Cerveza', 6500) }, by === 'B' ? beto(4_000) : carla);
  const check = sent.checks[0]?.id ?? '';
  const charged = addPayment(
    onB,
    { checkId: check, method: 'cash', amount: 9000, tip: 0, tendered: 9000 },
    beto(5_000),
    id(700),
  );
  const closedByB = closeIfPaid(charged, beto(5_000));
  const gringa = (offlineOnA.lines ?? []).at(-1);
  return computeOrder({
    ...closedByB,
    lines: [...(closedByB.lines ?? []), ...(gringa === undefined ? [] : [gringa])],
  });
}
