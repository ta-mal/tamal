import type { Order } from '@tamal/api-client';
import { deliveryAppOf } from '../../../local/deliveryApps';
import { otherReference } from '../../../local/paymentDocs';
import { type Form, switchMethod } from './draft';
import { pesosText } from './pesos';

/**
 * #1888 (proposed, recommended default, waiter loop r64): the delivery app an order with no table
 * is named for ("Rappi 4821"), or null. A table's order is never one.
 */
export function appOfOrder(order: Pick<Order, 'channel' | 'name'>): string | null {
  if (order.channel === 'dine_in') return null;
  return deliveryAppOf(order.name);
}

/** What an app payment says it is: the order's name when "Otro" takes it, else the app alone. */
export function appReference(order: Pick<Order, 'name'>, app: string): string {
  return otherReference(order.name) ?? app;
}

/**
 * The app picked as the method: a non-cash "Otro" payment whose reference names the app, so no
 * cash is counted and the corte finds it. No tip: the app pays the restaurant none, and an "Otro"
 * tip would be drawer cash owed to the waiter (security review R1).
 */
export function pickApp(form: Form, app: string, reference: string): Form {
  return { ...switchMethod(form, 'other'), app, reference, tip: 'none', tipText: '' };
}

/**
 * The form after the order's name changed while the sheet was open (another tablet renamed it):
 * an app's payment follows the new name (`app`, `reference`). When the name is no app's any more
 * it becomes a plain "Otro" with "Qué es" empty, never Efectivo: Cobrar then waits for the cashier
 * to say what it was, and no cash that never reached the drawer is recorded (security review
 * R2). A form on any other method is left as the cashier set it.
 */
export function followName(form: Form, app: string | null, reference: string | null): Form {
  if (form.app === undefined) return form;
  if (app === null || reference === null) return switchMethod(form, 'other');
  if (form.app === app && form.reference === reference) return form;
  return pickApp(form, app, reference);
}

/**
 * The pay sheet as it opens on a check that owes `due`: on Efectivo (design 6.1), or, on an order
 * named for a delivery app, on that app: the cashier only taps "Cobrar $X".
 */
export function firstForm(order: Pick<Order, 'channel' | 'name'>, due: number): Form {
  const start: Form = {
    method: 'cash',
    amountText: pesosText(due),
    tip: 'none',
    tipText: '',
    tenderedText: '',
    reference: '',
  };
  const app = appOfOrder(order);
  return app === null ? start : pickApp(start, app, appReference(order, app));
}
