import type { OrderCommands } from '../../../local/orderStore';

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
  unprinted?: string | null;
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
      const sent = await run.sendOrder(orderId);
      const [bad] = sent.failed;
      // #1130: a ticket that did not come out still counts as sent; the alert names every such
      // station, to tell the kitchen by hand.
      if (bad === undefined) done.kitchen = true;
      const unprinted = sent.unprinted.map((u) =>
        says.kitchenUnprinted(u.stationName, says.printFailure(u.reason)),
      );
      done.unprinted = unprinted.length > 0 ? unprinted.join(' ') : null;
      const parts = [
        ...(bad === undefined ? [] : [says.kitchenFailed(says.printFailure(bad.reason))]),
        ...unprinted,
      ];
      if (parts.length > 0) kitchen = parts.join(' ');
    } catch (failure) {
      kitchen = says.kitchenFailed(says.error(failure));
    }
  } else {
    kitchen = done.unprinted ?? null;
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
