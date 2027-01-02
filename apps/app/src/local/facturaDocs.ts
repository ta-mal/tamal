import type { Order } from '@tamal/api-client';
import { type Actor, eventOf, instantOf, saved } from './orderDocs';

/**
 * TM-2325 (proposed, recommended default "factura-unica", waiter loop r168): "Pide factura" as a
 * pure function like `handedOutDocs.ts`. The guest's data goes only in `factura_request`
 * (`factura.ts`); the order gets a bare fact every tablet reads: one `factura_requested` event,
 * `data` `{check_id}` (null: the whole order), nothing of the guest (contract 5.16 item 5, as
 * amended). Set once: the earliest stands, so a check already asked for gets no second one.
 */

/** Whether the order already says a factura was asked for this check (null: the whole order). */
export function facturaAskedOn(order: Order, checkId: string | null): boolean {
  return (order.events ?? []).some(
    (event) =>
      event.kind === 'factura_requested' &&
      ((event.data as { check_id?: unknown } | null | undefined)?.check_id ?? null) === checkId,
  );
}

/** The order with its `factura_requested` for `checkId`; unchanged when it has one already. */
export function recordFacturaAsked(order: Order, actor: Actor, checkId: string | null): Order {
  if (facturaAskedOn(order, checkId)) return order;
  const at = instantOf(actor.now);
  // the whole order leaves `check_id` out (the contract reads that as null)
  const data = checkId === null ? {} : { check_id: checkId };
  return saved(order, at, {}, [eventOf('factura_requested', actor, at, data)]);
}
