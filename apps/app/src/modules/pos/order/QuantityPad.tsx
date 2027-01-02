import { MONEY_LIMITS } from '@tamal/money';
import { S } from '../../../strings';
import { GuestPad } from './GuestPad';

/** The most of one dish a line takes: what the stepper's "+" stops at (`MONEY_LIMITS.maxCount`). */
export const QUANTITY_MAX = MONEY_LIMITS.maxCount;

/**
 * TM-2344 (proposed, recommended default, waiter loop r177): the number on an unsent line's
 * stepper, and the dish sheet's "Cantidad", open the guests' number pad: 12 Coronas are the
 * number, 1, 2, OK. 1 to 9999; 0 is no quantity (a line is taken off with its own button).
 */
export function QuantityPad({
  onOk,
  onClose,
}: {
  onOk: (qty: number) => void;
  onClose: () => void;
}) {
  return <GuestPad onOk={onOk} onClose={onClose} max={QUANTITY_MAX} title={S.pos.item.quantity} />;
}
