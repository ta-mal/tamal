import type { Order } from '@tamal/api-client';
import { useCallback, useRef, useState } from 'react';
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

  // The order whose bill is on the screen, and the prints still running: a print that ends after
  // the sheet closed or moved to another table must not speak for the new one.
  const current = useRef<string | null>(null);
  const inFlight = useRef(0);

  const print = useCallback(
    async (orderId: string) => {
      if (commands === null) return;
      inFlight.current += 1;
      setBusy(true);
      setNote(null);
      const say = (next: { tone: 'ok' | 'bad'; text: string }) => {
        if (current.current === orderId) setNote(next);
      };
      try {
        const outcome = await commands.printBill(orderId);
        // Not on a `timeout`: the bill may have come out (see useOrderActions.printBill).
        if (!outcome.ok && outcome.reason !== 'timeout') {
          await commands.billShown(orderId).catch(() => undefined);
        }
        say(
          outcome.ok
            ? { tone: 'ok', text: S.pos.ticket.billPrinted }
            : {
                tone: 'bad',
                text: S.pos.ticket.billNotPrinted(printFailureText(outcome.reason)),
              },
        );
      } catch (failure) {
        say({ tone: 'bad', text: messageOf(failure) });
      } finally {
        inFlight.current -= 1;
        setBusy(inFlight.current > 0);
      }
    },
    [commands],
  );

  // #1214: paper with dishes the kitchen never got would be a bill for food nobody is making.
  const [held, setHeld] = useState(false);
  const show = useCallback(
    (order: Order) => {
      current.current = order.id;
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
    current.current = null;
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
