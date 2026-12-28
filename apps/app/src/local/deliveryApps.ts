import type { Order } from '@tamal/api-client';
import { MAX_ORDER_NAME } from './orderDocs';
import { TRANSFER_REFERENCE_MAX } from './paymentDocs';

/**
 * #1888 (proposed, recommended default, waiter loop r64): the delivery apps a counter or take-out
 * order is named for with one chip. The app pays the restaurant later, so its orders are charged
 * as a non-cash "Otro" payment that says the app, and the corte groups them under "Apps de
 * reparto". The same list for every location for now.
 * TODO: #1891 a location setting so the owner edits this list (Ajustes del punto de venta).
 */
export const DELIVERY_APPS: readonly string[] = ['Rappi', 'Uber Eats', 'DiDi Food'];

/** The apps the name sheet offers: only on an order with no table. */
export function appsFor(channel: Order['channel']): readonly string[] {
  return channel === 'dine_in' ? [] : DELIVERY_APPS;
}

/**
 * The most an app's order number may take: what is left of an "Otro" reference (30) after the
 * app and a space, so the payment keeps the number (security review R1).
 */
export function appNumberMax(app: string): number {
  return Math.max(0, TRANSFER_REFERENCE_MAX - app.length - 1);
}

/** The most digits an "Otro" reference takes (`otherReference` refuses 13 or more). */
const APP_NUMBER_DIGITS = 12;

/** What the number field keeps of what is typed: the letters, digits, spaces, "-" and "." an
 * "Otro" reference takes (`otherReference`), at most 12 digits, up to `appNumberMax`. */
export function appNumberText(app: string, typed: string): string {
  let digits = 0;
  return typed
    .normalize('NFKC')
    .replace(/[^\p{L}0-9 .-]/gu, '')
    .replace(/[0-9]/g, (digit) => {
      digits += 1;
      return digits <= APP_NUMBER_DIGITS ? digit : '';
    })
    .slice(0, appNumberMax(app));
}

/** The order's name for `app` and the app's own order number (optional): "Rappi 4821". */
export function appOrderName(app: string, number: string): string {
  const clean = number.trim().replace(/\s+/g, ' ');
  return (clean === '' ? app : `${app} ${clean}`).slice(0, MAX_ORDER_NAME);
}

function spaced(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

/**
 * The app a name or a payment's reference starts with ("Rappi 4821" is Rappi), or null. Spelled
 * as the chip writes it, capitals included, so a guest the cashier named "Didi" or "rappi" by hand
 * is no app order and Cobrar stays on Efectivo (skeptic review R1); extra spaces do not matter.
 * The app's name must end there or be followed by something that is no letter ("Rappi#12" is
 * Rappi; "Rappidito" is not).
 */
export function deliveryAppOf(text: string | null | undefined): string | null {
  if (text == null) return null;
  const clean = spaced(text);
  for (const app of DELIVERY_APPS) {
    if (!clean.startsWith(app)) continue;
    const next = clean.slice(app.length, app.length + 1);
    if (next === '' || !/\p{L}/u.test(next)) return app;
  }
  return null;
}
