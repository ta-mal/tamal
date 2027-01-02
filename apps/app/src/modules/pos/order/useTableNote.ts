import type { Order } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOrderCommands } from '../../../local/orderStore';
import { textOrNull } from '../../../local/orderDocs';
import { messageOf, type OrderTarget } from '../useOrderActions';

/**
 * What a note said before the order existed still owes the order once it is read back: the note
 * to save, or `undefined` when there is nothing to add. As the first dish's write does
 * (`addDish`), it only fills an order with no note: a note another tablet set first stays (the
 * chip then shows it), and a note put on and taken off again never clears anything.
 */
export function heldNoteToSave(
  held: string | null | undefined,
  order: Pick<Order, 'status' | 'table_id' | 'note'>,
): string | undefined {
  // TODO: #2274 merge the held text after a note another tablet set first, instead of dropping it.
  // TODO: #1892 save an edit made while the first dish (which sent the held note) was saving.
  if (held == null || order.status !== 'open' || order.table_id == null) return undefined;
  return (order.note?.trim() ?? '') === '' ? held : undefined;
}

/**
 * #1883 "Nota de mesa" (proposed, recommended default): the note of a table's order, what its chip
 * shows and what saving a note does. Before the order exists (the first dish opens it) the note is
 * held and goes into the order with the first dish (`target`); a note said while that dish was
 * being saved is saved once the order is read back. After, it is saved at once, with its own clock
 * (`changed_at.note`). It never blocks a send or a payment: a refused note only shows its message.
 */
export function useTableNote(target: OrderTarget, order: Order | null) {
  const commands = useOrderCommands();
  /** `undefined`: nothing said before the order existed. */
  const heldRef = useRef<string | null | undefined>(undefined);
  const [held, setHeld] = useState<string | null | undefined>(undefined);
  /** What the chip shows while a save of it is in flight (`undefined`: the order's own). */
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const saves = useRef(0);
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(
    (orderId: string, next: string | null) => {
      if (commands === null) return;
      const mine = ++saves.current;
      setPending(next);
      commands
        .setTableNote(orderId, next)
        .catch((failure: unknown) => {
          setError(messageOf(failure));
        })
        .finally(() => {
          if (saves.current === mine) setPending(undefined);
        });
    },
    [commands],
  );

  const choose = useCallback(
    (next: string | null) => {
      setError(null);
      let clean: string | null;
      try {
        clean = textOrNull(next);
      } catch (failure) {
        setError(messageOf(failure));
        return;
      }
      if (order === null) {
        heldRef.current = clean;
        setHeld(clean);
      } else {
        save(order.id, clean);
      }
    },
    [order, save],
  );

  /**
   * TM-2271: a dish note's overflow added to the table note. True once it is saved, or held for
   * the order's first dish; false when it could not be (the text then stays where it was).
   */
  const commit = useCallback(
    async (next: string | null): Promise<boolean> => {
      if (commands === null) return false;
      setError(null);
      if (order === null) {
        heldRef.current = textOrNull(next);
        setHeld(heldRef.current);
        return true;
      }
      try {
        await commands.setTableNote(order.id, next);
        return true;
      } catch (failure) {
        setError(messageOf(failure));
        return false;
      }
    },
    [commands, order],
  );

  const orderId = order?.id ?? null;
  useEffect(() => {
    // The ref, not this render's state: said before the order existed, still owed to it.
    const owed = heldRef.current;
    if (order === null || owed === undefined) return;
    heldRef.current = undefined;
    setHeld(undefined);
    const toSave = heldNoteToSave(owed, order);
    if (toSave !== undefined) save(order.id, toSave);
    // Only when the order appears: later notes go straight to the order.
  }, [orderId]);

  const note =
    order === null
      ? (held ?? null)
      : pending !== undefined
        ? pending
        : (order.note?.trim() ?? '') === ''
          ? null
          : (order.note ?? null);
  // The chip is for a table's open order.
  const offered =
    order === null ? target.tableId !== null : order.table_id != null && order.status === 'open';
  // The target the first dish opens the order with: the held note goes in that same write, so
  // leaving right after the first dish keeps it. One object while nothing changes.
  const withNote = useMemo<OrderTarget>(
    () => (held === undefined ? target : { ...target, note: held }),
    [target, held],
  );
  return { note, choose, commit, offered, error, target: withNote };
}
