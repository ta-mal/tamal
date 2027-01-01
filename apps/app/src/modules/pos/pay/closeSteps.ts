import type { OrderCommands } from '../../../local/orderStore';
import { partialSend } from '../sendPartial';

export type ReceiptState = 'printing' | 'ok' | 'none' | { failed: string };

/** What already went: a retry redoes only the step that failed, never a receipt that came out. */
export interface Done {
  kitchen: boolean;
  receipt: boolean;
  /**
   * #1148: what was said about dishes sent to the kitchen screen whose ticket did not come out.
   * A retry has no kitchen step to redo, but the dishes are still not on paper: the warning
   * stays until the cashier leaves.
   */
  unprinted?: Record<string, string>;
}

/** The words for what can go wrong, given by the screen so these steps need no screen. */
export interface Says {
  kitchenFailed: (reason: string) => string;
  /** #1130: sent to the kitchen screen but no ticket came out. */
  kitchenUnprinted: (station: string, reason: string) => string;
  printFailure: (reason: string) => string;
  error: (failure: unknown) => string;
}

/**
 * The steps after an order closed: what the kitchen never got is sent, then the receipt prints.
 * A person without `pos.pay` may have closed the order (the last unsent dish taken off after a
 * part payment): the kitchen still gets its dishes, the receipt is the cashier's, so
 * `printReceipt` is never called for them.
 */
export async function closeSteps(
  run: Pick<OrderCommands, 'sendOrder' | 'printReceipt'>,
  orderId: string,
  mayPrint: boolean,
  done: Done,
  says: Says,
  /** Called as soon as the kitchen step ended, so its alert need not wait for the receipt. */
  onKitchen?: (kitchen: string | null) => void,
): Promise<{ kitchen: string | null; receipt: ReceiptState }> {
  let kitchen: string | null = null;
  if (!done.kitchen) {
    try {
      // TODO: #1639 hold a dish that ran out while the pay sheet was open (it is still charged).
      // #2170 (proposed, recommended default, waiter loop r134): a closed bill never sends a dish
      // "En espera": Cobrar asked about it first ("Enviar y cobrar" or "Quitar y cobrar").
      // TODO: #2187 a dish another tablet held while the pay sheet was open stays on the bill.
      // #1837: the bill is already paid, so every other dish goes even if the kitchen closed
      // meanwhile (a sale that happened is never lost); the server flags those dishes
      // `kitchen_closed_sent` for the kitchen and the manager.
      const sent = await run.sendOrder(orderId, undefined, undefined, 'ready', {
        afterPayment: true,
      });
      const [bad] = sent.failed;
      // #1130: a ticket that did not come out still counts as sent; the alert names every such
      // station, to tell the kitchen by hand.
      if (bad === undefined) done.kitchen = true;
      // A station's warning is kept for good: a retry sends only what is still unsent, so it
      // never says again what an earlier try already left without a ticket.
      const known = (done.unprinted ??= {});
      for (const u of sent.unprinted) {
        known[u.stationName] = says.kitchenUnprinted(u.stationName, says.printFailure(u.reason));
      }
      const parts = [
        ...(bad === undefined ? [] : [says.kitchenFailed(says.printFailure(bad.reason))]),
        ...Object.values(known),
      ];
      if (parts.length > 0) kitchen = parts.join(' ');
    } catch (failure) {
      // A save that failed after other stations were saved as sent without a ticket: those
      // stations are still told (`partial`, set by `sendOrder`).
      const partial = partialSend(failure);
      const known = (done.unprinted ??= {});
      for (const u of partial.unprinted) {
        known[u.stationName] = says.kitchenUnprinted(u.stationName, says.printFailure(u.reason));
      }
      kitchen = [says.kitchenFailed(says.error(failure)), ...Object.values(known)].join(' ');
    }
  } else {
    const known = Object.values(done.unprinted ?? {});
    kitchen = known.length > 0 ? known.join(' ') : null;
  }
  onKitchen?.(kitchen);
  if (!mayPrint) return { kitchen, receipt: 'none' };
  if (done.receipt) return { kitchen, receipt: 'ok' };
  try {
    const outcome = await run.printReceipt(orderId);
    done.receipt = outcome.ok;
    return {
      kitchen,
      receipt: outcome.ok ? 'ok' : { failed: says.printFailure(outcome.reason) },
    };
  } catch (failure) {
    return { kitchen, receipt: { failed: says.error(failure) } };
  }
}
