import type { OrderCommands } from '../../../local/orderStore';

export type ReceiptState = 'printing' | 'ok' | 'none' | { failed: string };

/** What already went: a retry redoes only the step that failed, never a receipt that came out. */
export interface Done {
  kitchen: boolean;
  receipt: boolean;
}

/** The words for what can go wrong, given by the screen so these steps need no screen. */
export interface Says {
  kitchenFailed: (reason: string) => string;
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
      if (bad === undefined) done.kitchen = true;
      else kitchen = says.kitchenFailed(says.printFailure(bad.reason));
    } catch (failure) {
      kitchen = says.kitchenFailed(says.error(failure));
    }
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
