import { S } from '../../../strings';
import { parsePesos } from '../pay/pesos';

/**
 * The opening float typed on "Abrir turno" (and "Corregir fondo", TM-2258): centavos, 0 included
 * (an empty drawer is a float), or the words that ask for it. Never the "mayor que cero" message
 * of the other amount fields: the float accepts $0 (waiter loop r151).
 */
export function openingFloatOf(text: string): { cents: number } | { error: string } {
  const cents = parsePesos(text);
  return cents === null ? { error: S.pos.cash.floatEmpty } : { cents };
}
