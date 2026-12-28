import type { Order } from '@tamal/api-client';
import { MAX_ORDER_NAME } from './orderDocs';

/**
 * #1888 (proposed, recommended default, waiter loop r64): the delivery apps a counter or take-out
 * order is named for with one chip. The app pays the restaurant later, so its orders are charged
 * as a non-cash "Otro" payment that says the app, and the corte groups them under "Apps de
 * reparto". The same list for every location for now.
 * TODO: #1891 a location setting so the owner edits this list (Ajustes del punto de venta).
 */
export const DELIVERY_APPS: readonly string[] = ['Rappi', 'Uber Eats', 'DiDi'];

/** The apps the name sheet offers: only on an order with no table. */
export function appsFor(channel: Order['channel']): readonly string[] {
  return channel === 'dine_in' ? [] : DELIVERY_APPS;
}

/** The order's name for `app` and the app's own order number (optional): "Rappi 4821". */
export function appOrderName(app: string, number: string): string {
  const clean = number.trim().replace(/\s+/g, ' ');
  return (clean === '' ? app : `${app} ${clean}`).slice(0, MAX_ORDER_NAME);
}

function fold(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es-MX');
}

/**
 * The app a name or a payment's reference starts with ("Rappi 4821" is Rappi), whatever its case
 * or spaces, or null. The app's name must end there or be followed by something that is no
 * letter ("Rappi#12" is Rappi; "Rappidito" is not).
 */
export function deliveryAppOf(text: string | null | undefined): string | null {
  if (text == null) return null;
  const folded = fold(text);
  for (const app of DELIVERY_APPS) {
    const name = fold(app);
    if (!folded.startsWith(name)) continue;
    const next = folded.slice(name.length, name.length + 1);
    if (next === '' || !/\p{L}/u.test(next)) return app;
  }
  return null;
}
