import type { TakenMethod } from '../../../local/paymentDocs';
import { formatCentavos, S } from '../../../strings';
import { parsePesos } from './pesos';

const T = S.pos.pay;

/**
 * #2349 (waiter loop r178): "Monto a cobrar" comes filled with what is owed, so a tap selects it
 * all, as "Otro monto" does, and the amount typed replaces it (50, never 5080.00).
 */
// TODO: #2353 keep the selection after the finger lifts in WebKit (iPad); announce the reason.
export function selectOnFocus(event: { currentTarget: { select(): void } }): void {
  event.currentTarget.select();
}

/**
 * #2349: why Cobrar cannot take the amount typed, said under the field before anybody taps the
 * greyed button; null when it can, and for a blank field or text that is no amount (Cobrar's own
 * message says those). Read in whole centavos (`parsePesos`), never as a float. Cash over what is
 * owed points to "Recibido": what the guest hands over goes there and the change comes from it.
 */
export function amountReason(text: string, due: number, method: TakenMethod): string | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('-')) {
    return parsePesos(trimmed.slice(1)) === null ? null : T.amountNotPositive;
  }
  const amount = parsePesos(trimmed);
  if (amount === null) return null;
  if (amount < 1) return T.amountNotPositive;
  if (amount > due) return T.amountOver(formatCentavos(due), method === 'cash');
  return null;
}
