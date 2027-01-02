import type { Order } from '@tamal/api-client';
import { onServerClock } from '../../../local/serverClock';
import { kitchenMissingOf, type KitchenWaitOptions } from '../floor/kitchenWait';

/**
 * TM-1963 on Cobrar ("Faltan N platos por salir de cocina"), read now. TM-2153: the dishes' sends
 * are stamped on the server's clock, so the count reads "now" on that clock too.
 */
export function kitchenMissingNow(
  orders: readonly Order[],
  options: KitchenWaitOptions,
  tabletNowMs: number = Date.now(),
): number {
  return kitchenMissingOf(orders, onServerClock(tabletNowMs), options);
}
