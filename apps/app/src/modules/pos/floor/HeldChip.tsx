import type { Order } from '@tamal/api-client';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { type HeldAge, type HeldSend, heldAgeOf, heldSendTargets } from './heldAge';
import type { KitchenWaitOptions } from './kitchenWait';
import { Said } from './Said';

/**
 * TM-2169: what a tile knows about its held dishes: their age (one bill on the tile only) and
 * what "Mandar N en espera" would send (only when the tile is open and can send).
 */
export function heldOnTile(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions,
  soldOut: ReadonlySet<string> | undefined,
  { open, sendable }: { open: boolean; sendable: boolean },
): { age: HeldAge | null; targets: HeldSend[]; plates: number } {
  const first = orders[0];
  const age =
    open && orders.length === 1 && first !== undefined ? heldAgeOf(first, nowMs, options) : null;
  const targets = open && sendable ? heldSendTargets(orders, nowMs, options, soldOut) : [];
  return { age, targets, plates: targets.reduce((sum, each) => sum + each.plates, 0) };
}

/**
 * #1714: "2 en espera", calm. TM-2169: with its age, how long the rest of the order has been out;
 * amber once nothing is left in the kitchen.
 */
export function HeldFact({ held, age }: { held: number; age: HeldAge | null | undefined }) {
  if (age == null) {
    return (
      <b className="pos-waiting" data-testid="tile-waiting">
        {S.pos.waiting(held)}
      </b>
    );
  }
  return (
    <b
      className={`pos-waiting${age.late ? ' is-late' : ''}`}
      data-testid="tile-waiting"
      data-late={age.late ? 'true' : undefined}
    >
      <Said
        seen={S.pos.waitingFor(held, age.minutes)}
        spoken={S.pos.waitingForSpoken(held, age.minutes, age.late)}
      />
    </b>
  );
}

/** TM-2169: "Mandar N en espera", its own button beside the tile's (a button holds no button). */
export function SendHeldChip({
  plates,
  tableLabel,
  onSend,
}: {
  plates: number;
  tableLabel: string;
  onSend: () => void;
}) {
  return (
    <button
      type="button"
      className="pos-table-send-held"
      data-testid="tile-send-held"
      aria-label={S.pos.sendWaitingSpoken(plates, tableLabel)}
      onClick={onSend}
    >
      <span className="pos-pill is-late">
        <Icon name="check" />
        {S.pos.sendWaiting(plates)}
      </span>
    </button>
  );
}
