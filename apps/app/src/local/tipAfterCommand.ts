import { hasPermission, type Order } from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import type { Actor } from './orderDocs';
import type { Who } from './orderStore';
import { readPaymentShift } from './queries';
import { addTipAfter, type TipAfterInput } from './tipAfterDocs';

/** What the screen asks for: the person's rights and the drawer are the tablet's to read. */
export type TipAfterCommandInput = Omit<TipAfterInput, 'mayAllowBigTip' | 'atTable'>;

/**
 * #2043 (proposed): "Agregar propina" on a closed bill, for `orderStore`'s `tipAfter` (the caller
 * checks `pos.pay` first). The tip goes into the shift a payment would (`readPaymentShift`, as
 * Cobrar); a big tip is the person's to allow when they hold `pos.discount`; cash is a waiter's at
 * the table exactly when Cobrar would make it so (#1449, `collectsAtTable`).
 */
export async function tipAfterOn(
  db: LocalDb,
  who: Pick<Who, 'deviceId' | 'permissions' | 'collectsAtTable'>,
  order: Order,
  input: TipAfterCommandInput,
  actor: Actor,
): Promise<Order> {
  const shift = await readPaymentShift(db, who.deviceId);
  return addTipAfter(
    order,
    {
      ...input,
      mayAllowBigTip: hasPermission(who.permissions, 'pos.discount'),
      atTable: who.collectsAtTable === true,
    },
    actor,
    shift?.id ?? '',
  );
}
