import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../local/fixtures.testing';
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
