import type { Order } from '@tamal/api-client';
import { useCallback, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import { S } from '../../../strings';
import { unsentLines } from '../orders';
import { messageOf, printFailureText } from '../useOrderActions';

/**
 * #1242: "Imprimir cuenta" from the floor. The bill is on the screen at once (#1131); the paper
 * is asked for in the same tap, and what the print did is said under the bill. Dishes nobody sent
 * show marked on the bill and count in its total (#1224), as on the order screen.
 */
export function useFloorBill() {
  const commands = useOrderCommands();
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const print = useCallback(
    async (orderId: string) => {
      if (commands === null) return;
      setBusy(true);
      setNote(null);
      try {
        const outcome = await commands.printBill(orderId);
        // Not on a `timeout`: the bill may have come out (see useOrderActions.printBill).
        if (!outcome.ok && outcome.reason !== 'timeout') {
          await commands.billShown(orderId).catch(() => undefined);
        }
        setNote(
          outcome.ok
            ? { tone: 'ok', text: S.pos.ticket.billPrinted }
            : {
                tone: 'bad',
                text: S.pos.ticket.billNotPrinted(printFailureText(outcome.reason)),
              },
        );
      } catch (failure) {
        setNote({ tone: 'bad', text: messageOf(failure) });
      } finally {
        setBusy(false);
      }
    },
    [commands],
  );

  // #1214: paper with dishes the kitchen never got would be a bill for food nobody is making.
  const [held, setHeld] = useState(false);
  const show = useCallback(
    (order: Order) => {
      setShown(order.id);
      if (unsentLines(order).length > 0) {
        setHeld(true);
        setNote({ tone: 'bad', text: S.pos.floor.actions.unsentHeld });
        return;
      }
      setHeld(false);
      void print(order.id);
    },
    [print],
  );
  const close = useCallback(() => {
    setShown(null);
    setNote(null);
    setHeld(false);
  }, []);
  const again = useCallback(
    async (orderId: string) => {
      setHeld(false);
      await print(orderId);
    },
    [print],
  );
  return { shown, busy, note, held, show, close, again };
}
