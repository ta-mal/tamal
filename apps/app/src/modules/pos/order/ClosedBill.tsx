import type { Order, OrderLine, Station } from '@tamal/api-client';
import { type ComponentProps, useState } from 'react';
import { billNow } from '../../../local/dishRefund';
import type { RemakeDishInput } from '../../../local/orderStore';
import { closedDue } from '../closedDue';
import { ClosedAccount } from './ClosedAccount';
import { RemakeSheet } from './RemakeSheet';
import { closedRemakeNote } from './remakeStation';

type AccountProps = Omit<ComponentProps<typeof ClosedAccount>, 'onRemake' | 'remakeNote'>;

/**
 * Whether the closed bill may be called paid ("La cuenta sigue pagada."): a payment stands,
 * nothing is due (#1988 "Falta cobrar") and it was not given back whole (#1851 "Total actual
 * $0.00"). A staff meal closed at $0.00 (#1854) was never paid.
 */
function paidInFull(order: Order): boolean {
  const after = billNow(order);
  return (
    closedDue(order) === null &&
    (order.payments ?? []).some((p) => p.reversal == null) &&
    !(after !== null && after.now === 0)
  );
}

/**
 * A closed (paid) bill on the order screen: its account, with "Rehacer" on each sent dish.
 *
 * #2095 (waiter loop r113): "Rehacer" here opens the same remake sheet as on an open order
 * (Rehacer, a chip, "Enviar a cocina": 3 taps, no PIN, design "Rehacer"). The remake is one more
 * fact on the closed order: it changes no price and charges nothing, so the bill stays paid and a
 * note on it says so. The order screen draws a closed bill on its own early branch, so the sheet
 * and its state live here, with the account they belong to.
 */
export function ClosedBill({
  remake,
  quickNotes,
  stations,
  ...account
}: AccountProps & {
  /** Sends the remake; answers the print failure to say, or null. Null: no "Rehacer". */
  remake: ((line: OrderLine, input: RemakeDishInput) => Promise<string | null>) | null;
  quickNotes: readonly string[];
  stations: readonly Station[];
}) {
  const [remaking, setRemaking] = useState<OrderLine | null>(null);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  return (
    <>
      <ClosedAccount
        {...account}
        remakeNote={note}
        {...(remake === null
          ? {}
          : {
              onRemake: (line: OrderLine) => {
                setNote(null);
                setRemaking(line);
              },
            })}
      />
      {remake !== null && remaking !== null && (
        <RemakeSheet
          line={remaking}
          quickNotes={quickNotes}
          stations={stations}
          onClose={() => {
            setRemaking(null);
          }}
          onConfirm={async (input) => {
            // A refusal rejects here: the sheet stays open and says why in its own words.
            const failed = await remake(remaking, input);
            setRemaking(null);
            setNote(
              failed === null
                ? {
                    bad: false,
                    text: closedRemakeNote(remaking, input, stations, paidInFull(account.order)),
                  }
                : { bad: true, text: failed },
            );
          }}
        />
      )}
    </>
  );
}
