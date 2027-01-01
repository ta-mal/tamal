import { useCallback, useRef } from 'react';
import type { OrderCommands } from '../../../local/orderStore';
import { S } from '../../../strings';
import { joinNames } from '../stationNames';
import { messageOf } from '../useOrderActions';
import type { HeldSend } from './heldAge';
import type { FloorTable } from '../../../local/queries';

/**
 * TM-2169 (proposed, recommended default (waiter loop r133)): "Mandar 1 en espera" on a table's
 * tile sends its held dishes to the kitchen in one tap, with the store's own `sendOrder` (the
 * same ticket, printing and sold-out rules as "Enviar en espera" on the order screen). Nothing
 * else of the order is touched. A second tap while one send is saving does nothing.
 */
export function useSendHeld({
  commands,
  say,
  fail,
}: {
  commands: OrderCommands | null;
  say: (toast: { text: string }) => void;
  fail: (text: string) => void;
}) {
  const busy = useRef(new Set<string>());
  return useCallback(
    async (each: FloorTable, targets: readonly HeldSend[]) => {
      const key = each.table.id;
      if (commands === null || targets.length === 0 || busy.current.has(key)) return;
      busy.current.add(key);
      try {
        const stations = new Set<string>();
        let unsure = false;
        for (const target of targets) {
          const result = await commands.sendOrder(
            target.orderId,
            target.lineIds,
            () => undefined,
            'waiting',
          );
          for (const sent of result.sent) stations.add(sent.stationName);
          if (result.failed.length > 0 || result.unprinted.length > 0) unsure = true;
        }
        if (unsure) fail(S.pos.floor.sendHeldCheck(each.table.label));
        else if (stations.size > 0) {
          say({
            text: S.pos.ticket.sentToast(
              S.pos.orderTitle.table(each.table.label),
              joinNames([...stations]),
            ),
          });
        }
      } catch (error) {
        fail(messageOf(error));
      } finally {
        busy.current.delete(key);
      }
    },
    [commands, say, fail],
  );
}
