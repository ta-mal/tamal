import type { Centavos } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import type { DeliveryAppTotal } from '@tamal/tickets';
import { DELIVERY_APPS, deliveryAppOf } from './deliveryApps';
import type { LocalReportInput } from './shiftReport';
import { countedPayments, ordersTaken, shiftsById } from './shiftRules';

/**
 * #1888 (proposed, recommended default, waiter loop r64): the money of the shift's drawer each
 * delivery app pays, as the tablet counts it (the server's corte has no such field, like D21's
 * card payments with no reference). An app payment is an "Otro" payment whose reference starts
 * with the app's name; it is never cash, so it is in no expected cash. Counted like `by_method`:
 * the drawer's counted payments, none reversed, none of a QR in review (a QR is no "Otro").
 * One row per app that paid, in the order of `DELIVERY_APPS`.
 * TODO: #1891 the same per-app rows in the server's corte (`ShiftReport`), so the owner checks
 * each app's payout from the back office too.
 */
export function deliveryAppTotals(input: LocalReportInput): DeliveryAppTotal[] {
  const { shift } = input;
  const weekdays = input.closedWeekdays ?? [];
  const known = shiftsById([
    ...input.shifts.filter((s) => s.location_id === shift.location_id),
    shift,
  ]);
  const ours = input.orders.filter((o) => o.location_id === shift.location_id);
  const taken = ordersTaken(shift, ours, known, weekdays);
  const byApp = new Map<string, Centavos[]>();
  for (const pay of countedPayments(shift, taken, known, weekdays)) {
    if (pay.method !== 'other') continue;
    const app = deliveryAppOf(pay.reference);
    if (app === null) continue;
    byApp.set(app, [...(byApp.get(app) ?? []), pay.amount]);
  }
  return DELIVERY_APPS.flatMap((app) => {
    const amounts = byApp.get(app);
    return amounts === undefined
      ? []
      : [{ app, count: amounts.length, amount: cappedSum(amounts) }];
  });
}
